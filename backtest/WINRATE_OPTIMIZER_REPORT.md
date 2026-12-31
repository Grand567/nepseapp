# Win-Rate Optimizer (Momentum + Broker family)

Selection uses IN-SAMPLE only (signals 2023-01-01 to 2024-10-01); OOS = 2024-10-01 onward. Top 5 picks/date by liquidity, signals every 5 sessions, full NEPSE costs + 7.5% CGT, T+1 open, T+2 lock. `*` = current fundamentals snapshot (look-ahead).

## OOS baseline (all liquid stocks) per exit
| Exit | N | Win% | Avg% | PF |
|---|--:|--:|--:|--:|
| X0 hold60, SL10 | 20774 | 32.7 | -2.27 | 0.62 |
| X1 hold60, SL8, TP10 | 20774 | 47.2 | -0.36 | 0.92 |
| X2 hold40, SL8, TP8 | 21682 | 50.6 | -0.41 | 0.89 |
| X3 hold60, SL10, TP15 | 20774 | 40.9 | -0.83 | 0.84 |
| X4 hold60, SL8, trail8 after +6% | 20774 | 52.8 | -1.24 | 0.65 |
| X5 hold40, SL10, TP6 | 21682 | 61.2 | -0.27 | 0.92 |
| X6 hold90, SL10, TP20, trail10 after +10% | 19444 | 50 | -1.06 | 0.78 |

## Top 15 by in-sample win rate (in-sample PF>=1.3, N>=80)
| Entry | Exit | In N | In Win% | In Avg% | In PF | OOS N | OOS Win% | OOS Avg% | OOS PF | OOS worst% |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| E6 E1 + quality* | X5 hold40, SL10, TP6 | 93 | 83.9 | 2.87 | 2.76 | 210 | 64.8 | 0.71 | 1.33 | -12 |
| E5 E1 + pullback 2-10% off 20d high | X5 hold40, SL10, TP6 | 129 | 82.9 | 2.73 | 2.77 | 245 | 67.8 | 1.09 | 1.53 | -12 |
| E6 E1 + quality* | X2 hold40, SL8, TP8 | 93 | 80.6 | 3.83 | 3.14 | 210 | 56.2 | 0.31 | 1.12 | -12 |
| E5 E1 + pullback 2-10% off 20d high | X6 hold90, SL10, TP20, trail10 after +10% | 129 | 79.8 | 6.16 | 3.98 | 195 | 56.4 | 0.35 | 1.11 | -12 |
| E6 E1 + quality* | X6 hold90, SL10, TP20, trail10 after +10% | 93 | 78.5 | 6.28 | 3.77 | 164 | 54.9 | -0.53 | 0.85 | -12 |
| E6 E1 + quality* | X1 hold60, SL8, TP10 | 93 | 77.4 | 4.61 | 3.17 | 191 | 52.4 | 0.73 | 1.24 | -12 |
| E6 E1 + quality* | X4 hold60, SL8, trail8 after +6% | 93 | 77.4 | 5.33 | 4.14 | 191 | 55.5 | -1.1 | 0.56 | -12 |
| E1 Mom67+Broker(15%,30%) | X5 hold40, SL10, TP6 | 180 | 76.7 | 1.92 | 1.88 | 290 | 70.7 | 1.51 | 1.77 | -15.9 |
| E5 E1 + pullback 2-10% off 20d high | X1 hold60, SL8, TP10 | 129 | 76.7 | 4.62 | 3.29 | 225 | 52.9 | 1.02 | 1.34 | -12 |
| E5 E1 + pullback 2-10% off 20d high | X2 hold40, SL8, TP8 | 129 | 76.7 | 3.26 | 2.7 | 245 | 58 | 0.84 | 1.34 | -12 |
| E5 E1 + pullback 2-10% off 20d high | X4 hold60, SL8, trail8 after +6% | 129 | 76.7 | 4 | 3.37 | 225 | 59.1 | -0.26 | 0.9 | -12 |
| E2 Mom67+Broker(20%,30%) | X5 hold40, SL10, TP6 | 179 | 76.5 | 1.91 | 1.86 | 288 | 70.1 | 1.41 | 1.71 | -15.9 |
| E5 E1 + pullback 2-10% off 20d high | X3 hold60, SL10, TP15 | 129 | 76 | 7.28 | 4.07 | 225 | 49.8 | 1.79 | 1.6 | -12 |
| E7 E4 + not overextended(ret10<15%) | X5 hold40, SL10, TP6 | 116 | 75.9 | 1.72 | 1.75 | 194 | 66 | 1.09 | 1.5 | -15.9 |
| E4 E1 + >SMA50 + RSI<=70 | X5 hold40, SL10, TP6 | 118 | 75.4 | 1.64 | 1.7 | 194 | 66 | 1.09 | 1.5 | -15.9 |

## Full grid
| Entry | Exit | In N | In Win% | In Avg% | In PF | OOS N | OOS Win% | OOS Avg% | OOS PF |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|
| E0 Mom67+Broker(10%,35%) | X0 hold60, SL10 | 265 | 57.7 | 10.12 | 3.45 | 356 | 49.7 | 2.43 | 1.65 |
| E0 Mom67+Broker(10%,35%) | X1 hold60, SL8, TP10 | 265 | 62.3 | 2.28 | 1.69 | 356 | 59.3 | 1.63 | 1.51 |
| E0 Mom67+Broker(10%,35%) | X2 hold40, SL8, TP8 | 265 | 62.3 | 1.38 | 1.44 | 376 | 61.2 | 1.32 | 1.49 |
| E0 Mom67+Broker(10%,35%) | X3 hold60, SL10, TP15 | 265 | 63.4 | 4.3 | 2.2 | 356 | 57 | 2.4 | 1.73 |
| E0 Mom67+Broker(10%,35%) | X4 hold60, SL8, trail8 after +6% | 265 | 62.3 | 1.37 | 1.48 | 356 | 63.8 | 0.32 | 1.12 |
| E0 Mom67+Broker(10%,35%) | X5 hold40, SL10, TP6 | 265 | 69.4 | 1.11 | 1.39 | 376 | 72.1 | 1.55 | 1.69 |
| E0 Mom67+Broker(10%,35%) | X6 hold90, SL10, TP20, trail10 after +10% | 265 | 66.8 | 2.99 | 1.88 | 327 | 58.7 | 1.54 | 1.44 |
| E1 Mom67+Broker(15%,30%) | X0 hold60, SL10 | 180 | 65 | 15.87 | 5.49 | 270 | 50 | 1.66 | 1.53 |
| E1 Mom67+Broker(15%,30%) | X1 hold60, SL8, TP10 | 180 | 70.6 | 3.57 | 2.36 | 270 | 57.4 | 1.49 | 1.53 |
| E1 Mom67+Broker(15%,30%) | X2 hold40, SL8, TP8 | 180 | 72.2 | 2.64 | 2.12 | 290 | 60.3 | 1.22 | 1.51 |
| E1 Mom67+Broker(15%,30%) | X3 hold60, SL10, TP15 | 180 | 68.9 | 5.62 | 2.75 | 270 | 54.4 | 2.06 | 1.71 |
| E1 Mom67+Broker(15%,30%) | X4 hold60, SL8, trail8 after +6% | 180 | 71.1 | 2.91 | 2.35 | 270 | 63.3 | 0.15 | 1.06 |
| E1 Mom67+Broker(15%,30%) | X5 hold40, SL10, TP6 | 180 | 76.7 | 1.92 | 1.88 | 290 | 70.7 | 1.51 | 1.77 |
| E1 Mom67+Broker(15%,30%) | X6 hold90, SL10, TP20, trail10 after +10% | 180 | 72.8 | 4.29 | 2.49 | 240 | 60 | 0.95 | 1.31 |
| E2 Mom67+Broker(20%,30%) | X0 hold60, SL10 | 179 | 64.8 | 15.96 | 5.49 | 268 | 50 | 1.66 | 1.53 |
| E2 Mom67+Broker(20%,30%) | X1 hold60, SL8, TP10 | 179 | 70.4 | 3.55 | 2.34 | 268 | 57.1 | 1.44 | 1.51 |
| E2 Mom67+Broker(20%,30%) | X2 hold40, SL8, TP8 | 179 | 72.1 | 2.62 | 2.1 | 288 | 60.1 | 1.15 | 1.48 |
| E2 Mom67+Broker(20%,30%) | X3 hold60, SL10, TP15 | 179 | 68.7 | 5.58 | 2.72 | 268 | 54.1 | 1.98 | 1.67 |
| E2 Mom67+Broker(20%,30%) | X4 hold60, SL8, trail8 after +6% | 179 | 70.9 | 2.92 | 2.35 | 268 | 62.7 | 0.08 | 1.04 |
| E2 Mom67+Broker(20%,30%) | X5 hold40, SL10, TP6 | 179 | 76.5 | 1.91 | 1.86 | 288 | 70.1 | 1.41 | 1.71 |
| E2 Mom67+Broker(20%,30%) | X6 hold90, SL10, TP20, trail10 after +10% | 179 | 72.6 | 4.22 | 2.45 | 238 | 59.7 | 0.87 | 1.28 |
| E3 Mom50+Broker(15%,30%) | X0 hold60, SL10 | 238 | 60.9 | 12.26 | 4.28 | 346 | 48.8 | 0.8 | 1.23 |
| E3 Mom50+Broker(15%,30%) | X1 hold60, SL8, TP10 | 238 | 68.5 | 3.17 | 2.14 | 346 | 58.7 | 1.55 | 1.54 |
| E3 Mom50+Broker(15%,30%) | X2 hold40, SL8, TP8 | 238 | 67.6 | 2.1 | 1.81 | 366 | 59 | 1.09 | 1.43 |
| E3 Mom50+Broker(15%,30%) | X3 hold60, SL10, TP15 | 238 | 65.5 | 4.92 | 2.44 | 346 | 54.9 | 1.93 | 1.62 |
| E3 Mom50+Broker(15%,30%) | X4 hold60, SL8, trail8 after +6% | 238 | 68.5 | 2.6 | 2.09 | 346 | 63.3 | 0.09 | 1.04 |
| E3 Mom50+Broker(15%,30%) | X5 hold40, SL10, TP6 | 238 | 73.5 | 1.5 | 1.63 | 366 | 68.9 | 1.3 | 1.62 |
| E3 Mom50+Broker(15%,30%) | X6 hold90, SL10, TP20, trail10 after +10% | 238 | 71.4 | 4.03 | 2.38 | 316 | 61.4 | 1.18 | 1.39 |
| E4 E1 + >SMA50 + RSI<=70 | X0 hold60, SL10 | 118 | 64.4 | 17.85 | 6.08 | 175 | 46.3 | 1.02 | 1.3 |
| E4 E1 + >SMA50 + RSI<=70 | X1 hold60, SL8, TP10 | 118 | 69.5 | 3.35 | 2.23 | 175 | 54.3 | 1.09 | 1.36 |
| E4 E1 + >SMA50 + RSI<=70 | X2 hold40, SL8, TP8 | 118 | 70.3 | 2.27 | 1.88 | 194 | 57.2 | 1 | 1.4 |
| E4 E1 + >SMA50 + RSI<=70 | X3 hold60, SL10, TP15 | 118 | 69.5 | 6.01 | 2.96 | 175 | 51.4 | 1.76 | 1.55 |
| E4 E1 + >SMA50 + RSI<=70 | X4 hold60, SL8, trail8 after +6% | 118 | 70.3 | 2.98 | 2.22 | 175 | 59.4 | -0.06 | 0.97 |
| E4 E1 + >SMA50 + RSI<=70 | X5 hold40, SL10, TP6 | 118 | 75.4 | 1.64 | 1.7 | 194 | 66 | 1.09 | 1.5 |
| E4 E1 + >SMA50 + RSI<=70 | X6 hold90, SL10, TP20, trail10 after +10% | 118 | 73.7 | 4.54 | 2.59 | 150 | 54.7 | 0.19 | 1.05 |
| E5 E1 + pullback 2-10% off 20d high | X0 hold60, SL10 | 129 | 72.1 | 17.86 | 7.5 | 225 | 44.9 | 1.39 | 1.43 |
| E5 E1 + pullback 2-10% off 20d high | X1 hold60, SL8, TP10 | 129 | 76.7 | 4.62 | 3.29 | 225 | 52.9 | 1.02 | 1.34 |
| E5 E1 + pullback 2-10% off 20d high | X2 hold40, SL8, TP8 | 129 | 76.7 | 3.26 | 2.7 | 245 | 58 | 0.84 | 1.34 |
| E5 E1 + pullback 2-10% off 20d high | X3 hold60, SL10, TP15 | 129 | 76 | 7.28 | 4.07 | 225 | 49.8 | 1.79 | 1.6 |
| E5 E1 + pullback 2-10% off 20d high | X4 hold60, SL8, trail8 after +6% | 129 | 76.7 | 4 | 3.37 | 225 | 59.1 | -0.26 | 0.9 |
| E5 E1 + pullback 2-10% off 20d high | X5 hold40, SL10, TP6 | 129 | 82.9 | 2.73 | 2.77 | 245 | 67.8 | 1.09 | 1.53 |
| E5 E1 + pullback 2-10% off 20d high | X6 hold90, SL10, TP20, trail10 after +10% | 129 | 79.8 | 6.16 | 3.98 | 195 | 56.4 | 0.35 | 1.11 |
| E6 E1 + quality* | X0 hold60, SL10 | 93 | 72 | 25.39 | 10.42 | 191 | 46.1 | 0.33 | 1.11 |
| E6 E1 + quality* | X1 hold60, SL8, TP10 | 93 | 77.4 | 4.61 | 3.17 | 191 | 52.4 | 0.73 | 1.24 |
| E6 E1 + quality* | X2 hold40, SL8, TP8 | 93 | 80.6 | 3.83 | 3.14 | 210 | 56.2 | 0.31 | 1.12 |
| E6 E1 + quality* | X3 hold60, SL10, TP15 | 93 | 73.1 | 7.02 | 3.64 | 191 | 50.8 | 1.05 | 1.37 |
| E6 E1 + quality* | X4 hold60, SL8, trail8 after +6% | 93 | 77.4 | 5.33 | 4.14 | 191 | 55.5 | -1.1 | 0.56 |
| E6 E1 + quality* | X5 hold40, SL10, TP6 | 93 | 83.9 | 2.87 | 2.76 | 210 | 64.8 | 0.71 | 1.33 |
| E6 E1 + quality* | X6 hold90, SL10, TP20, trail10 after +10% | 93 | 78.5 | 6.28 | 3.77 | 164 | 54.9 | -0.53 | 0.85 |
| E7 E4 + not overextended(ret10<15%) | X0 hold60, SL10 | 116 | 65.5 | 18.34 | 6.41 | 175 | 46.3 | 1.02 | 1.3 |
| E7 E4 + not overextended(ret10<15%) | X1 hold60, SL8, TP10 | 116 | 70.7 | 3.56 | 2.36 | 175 | 54.3 | 1.09 | 1.36 |
| E7 E4 + not overextended(ret10<15%) | X2 hold40, SL8, TP8 | 116 | 71.6 | 2.45 | 1.99 | 194 | 57.2 | 1 | 1.4 |
| E7 E4 + not overextended(ret10<15%) | X3 hold60, SL10, TP15 | 116 | 70.7 | 6.29 | 3.14 | 175 | 51.4 | 1.76 | 1.55 |
| E7 E4 + not overextended(ret10<15%) | X4 hold60, SL8, trail8 after +6% | 116 | 71.6 | 3.14 | 2.33 | 175 | 59.4 | -0.06 | 0.97 |
| E7 E4 + not overextended(ret10<15%) | X5 hold40, SL10, TP6 | 116 | 75.9 | 1.72 | 1.75 | 194 | 66 | 1.09 | 1.5 |
| E7 E4 + not overextended(ret10<15%) | X6 hold90, SL10, TP20, trail10 after +10% | 116 | 75 | 4.8 | 2.77 | 150 | 54.7 | 0.19 | 1.05 |
