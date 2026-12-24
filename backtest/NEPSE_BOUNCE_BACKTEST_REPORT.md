# NEPSE Index Bounce-Back Signal Backtest

Index: 2017-07-16 → 2026-12-23 (2346 sessions). Breadth from 2022 (pure equities). Signals evaluated at close, 10-session cooldown, forward returns are NEPSE index close-to-close.

- **False bottom %** = signal followed by a lower 10-session low within the next 10 sessions.
- **Reclaim (med)** = median sessions until index closes above MA20 (FastGate "Index > MA20" leg).

## FULL_2017_2026 (index-only signals)

| Signal | N | 5d% | 10d% | 20d% | Med 20d% | WR 10d | WR 20d | MAE 10d% | False Bottom | Reclaim MA20 (med) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| BASE: All days | 2276 | 0.17 | 0.35 | 0.72 | -0.32 | 46.4% | 48.3% | -2.78 | 49.9% | 10 |
| BASE: Index below MA20 | 1231 | -0.19 | -0.14 | 0.25 | -0.54 | 42.6% | 46.1% | -3.01 | 74.0% | 10 |
| S1: RSI14 crosses up through 30 | 33 | -0.48 | -0.77 | -0.42 | 0.15 | 43.8% | 53.1% | -3.64 | 59.4% | 12 |
| S2: Close back inside lower Bollinger (20,2) | 46 | -0.26 | -0.45 | 0.29 | 0.02 | 41.3% | 51.1% | -3.53 | 69.6% | 13 |
| S3: Oversold reclaim: DD ≥ 8% from 60d high + close crosses above EMA5 | 56 | -0.09 | -0.04 | -0.04 | 0.29 | 48.2% | 51.8% | -3.16 | 44.6% | 6 |
| S4: Selling-climax reversal: 20d low + close top 30% of range + turnover ≥ 1.2x | 4 | -0.62 | -1.42 | 0.95 | -3.67 | 25.0% | 25.0% | -4.63 | 50.0% | 21 |
| S5: Thrust day below MA20: +1.5% & turnover ≥ 1.3x | 8 | -0.62 | 0.43 | 1.98 | -1.12 | 50.0% | 50.0% | -3.61 | 25.0% | 8 |
| S6: Higher-low confirm: 20d low in last 5d + close > prior 3d high | 57 | -0.51 | -0.38 | -0.03 | -0.32 | 46.4% | 48.2% | -3.26 | 37.5% | 7 |
| S7: Index crosses above MA20 (current FastGate leg) | 76 | 0.29 | 0.60 | 1.16 | 0.77 | 47.4% | 56.6% | -2.52 | 28.9% | — |

## BREADTH_ERA_2022_2026 (all signals)

| Signal | N | 5d% | 10d% | 20d% | Med 20d% | WR 10d | WR 20d | MAE 10d% | False Bottom | Reclaim MA20 (med) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| BASE: All days | 1312 | -0.00 | 0.02 | 0.10 | -0.56 | 42.7% | 45.7% | -2.71 | 54.3% | 10 |
| BASE: Index below MA20 | 756 | -0.13 | -0.14 | -0.14 | -0.47 | 43.0% | 46.1% | -2.82 | 76.1% | 10 |
| S1: RSI14 crosses up through 30 | 17 | 0.23 | -0.13 | -0.48 | 1.00 | 50.0% | 62.5% | -3.18 | 62.5% | 8 |
| S2: Close back inside lower Bollinger (20,2) | 25 | 0.59 | 0.54 | 0.52 | 0.79 | 48.0% | 58.3% | -2.87 | 72.0% | 8 |
| S3: Oversold reclaim: DD ≥ 8% from 60d high + close crosses above EMA5 | 34 | -0.07 | -0.20 | -0.82 | -0.68 | 47.1% | 47.1% | -3.21 | 47.1% | 6 |
| S4: Selling-climax reversal: 20d low + close top 30% of range + turnover ≥ 1.2x | 1 | 1.08 | -2.44 | -4.37 | -4.37 | 0.0% | 0.0% | -5.35 | 0.0% | 22 |
| S5: Thrust day below MA20: +1.5% & turnover ≥ 1.3x | 3 | 1.17 | -1.19 | -3.50 | -4.37 | 33.3% | 33.3% | -4.23 | 0.0% | 4 |
| S6: Higher-low confirm: 20d low in last 5d + close > prior 3d high | 39 | -0.37 | -0.60 | -0.68 | -1.19 | 42.1% | 42.1% | -3.29 | 39.5% | 6 |
| S7: Index crosses above MA20 (current FastGate leg) | 45 | 0.25 | 0.38 | 0.87 | 0.21 | 44.4% | 53.3% | -2.64 | 26.7% | — |
| B1: Breadth thrust: adv% EMA10 from < 40% to > 60% within 10d | 12 | 1.07 | 2.47 | 3.06 | 2.63 | 50.0% | 58.3% | -2.39 | 8.3% | — |
| B2: % above MA20 crosses up 30% after < 20% within 10d | 31 | -0.61 | -1.27 | -1.14 | -1.10 | 35.5% | 41.9% | -3.40 | 35.5% | 10 |
| B3: Capitulation → reversal: adv% < 20% then > 65% within 3d | 59 | -0.21 | -0.30 | -0.37 | -1.10 | 45.8% | 45.8% | -3.23 | 55.9% | 9 |
| C1: Combo: S3 or S6 AND % above MA20 rising 3d | 30 | -0.61 | -0.98 | -1.69 | -0.70 | 48.3% | 44.8% | -3.36 | 55.2% | 6 |

## BLIND_OOS_2024_10_2026 (all signals)

| Signal | N | 5d% | 10d% | 20d% | Med 20d% | WR 10d | WR 20d | MAE 10d% | False Bottom | Reclaim MA20 (med) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| BASE: All days | 629 | -0.00 | -0.01 | -0.01 | -0.16 | 44.1% | 48.4% | -2.13 | 48.9% | 8 |
| BASE: Index below MA20 | 341 | 0.04 | 0.24 | 0.40 | 0.55 | 48.9% | 55.1% | -2.09 | 70.1% | 8 |
| S1: RSI14 crosses up through 30 | 6 | 1.57 | 0.51 | 1.27 | 2.31 | 60.0% | 80.0% | -2.40 | 40.0% | 8 |
| S2: Close back inside lower Bollinger (20,2) | 11 | 0.63 | 1.50 | 2.42 | 1.95 | 45.5% | 80.0% | -1.90 | 63.6% | 6 |
| S3: Oversold reclaim: DD ≥ 8% from 60d high + close crosses above EMA5 | 9 | 0.07 | 0.22 | -0.45 | 0.78 | 55.6% | 66.7% | -1.95 | 22.2% | 6 |
| S4: Selling-climax reversal: 20d low + close top 30% of range + turnover ≥ 1.2x | 1 | 1.08 | -2.44 | -4.37 | -4.37 | 0.0% | 0.0% | -5.35 | 0.0% | 22 |
| S5: Thrust day below MA20: +1.5% & turnover ≥ 1.3x | 1 | 1.08 | -2.44 | -4.37 | -4.37 | 0.0% | 0.0% | -5.35 | 0.0% | 22 |
| S6: Higher-low confirm: 20d low in last 5d + close > prior 3d high | 18 | 0.30 | -0.12 | 0.03 | 0.35 | 52.9% | 52.9% | -2.18 | 29.4% | 6 |
| S7: Index crosses above MA20 (current FastGate leg) | 22 | 0.48 | 0.07 | 0.86 | 0.42 | 45.5% | 54.5% | -2.00 | 18.2% | — |
| B1: Breadth thrust: adv% EMA10 from < 40% to > 60% within 10d | 2 | 1.97 | 2.26 | 1.52 | 1.52 | 50.0% | 50.0% | -0.08 | 0.0% | — |
| B2: % above MA20 crosses up 30% after < 20% within 10d | 11 | 0.18 | -0.22 | -0.04 | 0.09 | 45.5% | 54.5% | -1.72 | 18.2% | 1 |
| B3: Capitulation → reversal: adv% < 20% then > 65% within 3d | 20 | 0.41 | 0.33 | -0.09 | -0.20 | 55.0% | 50.0% | -2.23 | 45.0% | 6 |
| C1: Combo: S3 or S6 AND % above MA20 rising 3d | 11 | 0.47 | 0.82 | 0.99 | 1.29 | 70.0% | 70.0% | -1.47 | 40.0% | 4 |

## Current State (latest session)

```json
{
  "date": "2026-12-23",
  "close": 2573.58,
  "ma20": 2597.0134999999996,
  "rsi14": 37.04145046013917,
  "ddFrom60dHigh": -5.138610905311114,
  "low20": 2550.72,
  "advPct": 39.62264150943396,
  "advEma10": 40.234621925316155,
  "pctAboveMa20": 19.35483870967742,
  "turnoverVs20d": 1.0999017359739953
}
```
