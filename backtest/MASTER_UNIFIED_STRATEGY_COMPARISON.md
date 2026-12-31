# Master Unified Strategy Backdate Test (Previous vs Present vs Research vs Hybrids)

**Generated:** 2026-12-31T01:48:22.054Z | **Universe:** 278 corporate-action-adjusted pure NEPSE equities | **End Date:** 2026-12-29

**Identical Portfolio Simulation Rules:** Rs. 2,000,000 starting capital, capital-constrained non-overlapping slots, 5-session per-symbol cooldown, T+1 Open entry with chase/circuit guards, CDSC T+2 Demat lock, 5-tier SEBON brokerage + 0.015% SEBON + Rs. 25 DP + 7.5% CGT.

> `*` Strategies marked with `*` use the current fundamentals snapshot (`nepse_fundamentals_latest.json`) for Graham intrinsic values, so historical backtests carry static-fundamental look-ahead bias. All unmarked strategies are 100% strictly causal.

## Full 4-Year Cycle (2023-01-01 to 2026-12-29)

| Era | Strategy | Trades | Net Win% | Total Net% | CAGR% | Sharpe | MaxDD% | PF | AvgWin / AvgLoss | Exp% |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|
| Benchmark | 0_NEPSE_Official_Index | 0 | — | 22.43% | 5.48% | 0.38 | -18% | — | — | 100% |
| Previous | P1_Dots_StrongBuy_Legacy | 167 | **61.7%** | 83.48% | 17.32% | 1.04 | -16.22% | 1.58x | +8.35% / -8.09% | 79.7% |
| Previous | P2_Dots_5_Strong_SSD70 | 119 | **65.5%** | 83.87% | 17.38% | 1.37 | -11.5% | 1.91x | +8.63% / -8.01% | 48.2% |
| Previous | P3_Dots_8_TierAB_SSD85 | 141 | **64.5%** | 81.22% | 16.94% | 1.15 | -16.35% | 1.8x | +7.99% / -7.85% | 57.5% |
| Previous | P4_Clean_SSD85_20d | 318 | **54.7%** | 180.69% | 31.21% | 1.51 | -17.73% | 2.37x | +10.54% / -4.9% | 65.9% |
| Previous | P5_StrategyLab_EMA20_50 | 370 | **34.3%** | -61.78% | -22.36% | -0.95 | -66.53% | 0.73x | +10.24% / -7.11% | 90.1% |
| Present (Dec 30) | C1_AlphaSniper_T1_Graham* | 75 | **40%** | -3.74% | -1% | -0.11 | -14.45% | 0.83x | +4.53% / -3.51% | 23.1% |
| Present (Dec 30) | C2_AlphaSniper_T2_QuietAlpha | 192 | **41.1%** | -40.24% | -12.67% | -0.77 | -46.23% | 0.64x | +6.14% / -6.34% | 55% |
| Present (Dec 30) | C3_AlphaSniper_T3_15D_SM13* | 43 | **62.8%** | 22.34% | 5.45% | 1.19 | -4.98% | 2.35x | +5.99% / -4.26% | 12.8% |
| Present (Dec 30) | C4_AlphaSniper_TripleTrack_20d* | 208 | **40.4%** | -39.87% | -12.53% | -0.73 | -44.6% | 0.67x | +6.26% / -6.12% | 57.8% |
| Present (Dec 30) | C5_AlphaSniper_Triple_NoBrCap_40d* | 219 | **45.2%** | -13.15% | -3.64% | -0.11 | -41.25% | 0.92x | +8.31% / -7.17% | 74.2% |
| Research (Today) | R1_MomRS67_BrokerE0_Hold60 | 99 | **46.5%** | 55.01% | 12.23% | 0.6 | -33.13% | 1.42x | +17.16% / -9.7% | 94.9% |
| Research (Today) | R2_MomRS67_BrokerE1_TP6_SL10 | 239 | **69%** | 36.84% | 8.6% | 0.57 | -20.23% | 1.22x | +5.55% / -9.69% | 74.7% |
| Research (Today) | R3_MomRS67_BrokerE0_TP6_SL10 | 295 | **64.7%** | 18.94% | 4.67% | 0.35 | -28.79% | 1.1x | +5.42% / -8.8% | 82.9% |
| Research (Today) | R4_MomRS67_BrokerE0_TP15_SL10 | 147 | **53.1%** | 26.25% | 6.33% | 0.41 | -25.05% | 1.15x | +11.11% / -10.11% | 91.1% |
| Hybrid (New) | H1_Dots8_Plus_Churn35 | 96 | **70.8%** | 77.18% | 16.24% | 1.36 | -10.87% | 2.34x | +7.79% / -7.22% | 41.5% |
| Hybrid (New) | H2_Dots8_Plus_NB3_10_Churn35 | 96 | **70.8%** | 77.18% | 16.24% | 1.36 | -10.87% | 2.34x | +7.79% / -7.22% | 41.5% |
| Hybrid (New) | H3_Dots8_Churn35_HighWR_TP6 | 123 | **78%** | 67.14% | 14.47% | 1.55 | -7.74% | 2.2x | +5.09% / -7.49% | 36.7% |
| Hybrid (New) | H4_Dots8_Churn35_TP10_SL8_Trail | 117 | **67.5%** | 65.35% | 14.15% | 1.43 | -10.76% | 2.04x | +6.57% / -6% | 35.5% |
| Hybrid (New) | H5_Dots5_Pullback985_Churn35 | 41 | **80.5%** | 42.41% | 9.75% | 1.53 | -5.27% | 4.44x | +7.43% / -6.6% | 11.3% |
| Hybrid (New) | H6_MomBrokerE0_FastGate_TP6 | 202 | **68.8%** | 21.28% | 5.21% | 0.44 | -13.83% | 1.17x | +5.26% / -9.41% | 54.4% |
| Hybrid (New) | H7_MomBrokerE0_FastGate_TP12_SL8 | 201 | **62.2%** | 31.71% | 7.52% | 0.58 | -16.4% | 1.28x | +5.53% / -6.84% | 51.6% |
| Hybrid (New) | H8_GrandHybrid_Dots8_OR_MomE1_TP8 | 172 | **69.8%** | 132.35% | 24.84% | 1.78 | -11.37% | 2.08x | +7.17% / -7.46% | 52.6% |

## Blind Out-of-Sample (2024-10-01 to 2026-12-29)

| Era | Strategy | Trades | Net Win% | Total Net% | CAGR% | Sharpe | MaxDD% | PF | AvgWin / AvgLoss | Exp% |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|
| Benchmark | 0_NEPSE_Official_Index | 0 | — | -4.51% | -2.17% | -0.06 | -17.15% | — | — | 100% |
| Previous | P1_Dots_StrongBuy_Legacy | 87 | **62.1%** | 19.95% | 8.99% | 0.67 | -14.9% | 1.35x | +6.54% / -7.5% | 85.1% |
| Previous | P2_Dots_5_Strong_SSD70 | 69 | **63.8%** | 16.63% | 7.55% | 0.72 | -10.48% | 1.39x | +6.44% / -7.86% | 52.6% |
| Previous | P3_Dots_8_TierAB_SSD85 | 74 | **68.9%** | 32.33% | 14.18% | 1.16 | -12.72% | 1.78x | +6.48% / -7.35% | 56.8% |
| Previous | P4_Clean_SSD85_20d | 163 | **49.1%** | 43.73% | 18.74% | 1.29 | -11.08% | 2.05x | +8.79% / -3.7% | 60.7% |
| Previous | P5_StrategyLab_EMA20_50 | 193 | **32.1%** | -46.73% | -25.78% | -1.21 | -51.37% | 0.66x | +10.31% / -7.14% | 90.7% |
| Present (Dec 30) | C1_AlphaSniper_T1_Graham* | 50 | **40%** | -2.58% | -1.23% | -0.16 | -10.84% | 0.8x | +4.19% / -3.39% | 29.5% |
| Present (Dec 30) | C2_AlphaSniper_T2_QuietAlpha | 115 | **40.9%** | -29.44% | -15.22% | -1.1 | -36.39% | 0.61x | +5.65% / -6.28% | 57.6% |
| Present (Dec 30) | C3_AlphaSniper_T3_15D_SM13* | 28 | **64.3%** | 11.62% | 5.34% | 1.08 | -4.8% | 2.1x | +4.9% / -4.18% | 16.2% |
| Present (Dec 30) | C4_AlphaSniper_TripleTrack_20d* | 123 | **38.2%** | -32.54% | -17% | -1.12 | -36.91% | 0.6x | +6.18% / -6.27% | 60.3% |
| Present (Dec 30) | C5_AlphaSniper_Triple_NoBrCap_40d* | 134 | **41%** | -24.87% | -12.66% | -0.71 | -41.28% | 0.76x | +8.07% / -7.3% | 80.1% |
| Research (Today) | R1_MomRS67_BrokerE0_Hold60 | 50 | **40%** | -10.37% | -5.05% | -0.2 | -27.09% | 0.78x | +10.36% / -8.32% | 96% |
| Research (Today) | R2_MomRS67_BrokerE1_TP6_SL10 | 118 | **63.6%** | -4.65% | -2.23% | -0.06 | -20.35% | 0.96x | +5.23% / -9.12% | 86.2% |
| Research (Today) | R3_MomRS67_BrokerE0_TP6_SL10 | 143 | **62.9%** | 9.05% | 4.18% | 0.33 | -25.51% | 1.1x | +5.57% / -8.26% | 89.9% |
| Research (Today) | R4_MomRS67_BrokerE0_TP15_SL10 | 70 | **54.3%** | -0.34% | -0.16% | 0.08 | -21.92% | 0.99x | +9.7% / -10.87% | 94.3% |
| Hybrid (New) | H1_Dots8_Plus_Churn35 | 52 | **61.5%** | 4.91% | 2.3% | 0.26 | -10.93% | 1.18x | +5.75% / -7.55% | 50.5% |
| Hybrid (New) | H2_Dots8_Plus_NB3_10_Churn35 | 52 | **61.5%** | 4.91% | 2.3% | 0.26 | -10.93% | 1.18x | +5.75% / -7.55% | 50.5% |
| Hybrid (New) | H3_Dots8_Churn35_HighWR_TP6 | 70 | **70%** | 13.38% | 6.13% | 0.72 | -7.74% | 1.39x | +4.95% / -8.21% | 45.7% |
| Hybrid (New) | H4_Dots8_Churn35_TP10_SL8_Trail | 67 | **58.2%** | 11.07% | 5.09% | 0.56 | -10.83% | 1.3x | +6.49% / -6.68% | 45.2% |
| Hybrid (New) | H5_Dots5_Pullback985_Churn35 | 24 | **79.2%** | 16.1% | 7.32% | 1.18 | -5.28% | 2.91x | +6.52% / -8.48% | 12.5% |
| Hybrid (New) | H6_MomBrokerE0_FastGate_TP6 | 94 | **66%** | 3.46% | 1.63% | 0.19 | -14.35% | 1.07x | +5.46% / -9.31% | 57.5% |
| Hybrid (New) | H7_MomBrokerE0_FastGate_TP12_SL8 | 91 | **61.5%** | -0.45% | -0.21% | 0.05 | -15.9% | 0.99x | +5.09% / -7.54% | 55.9% |
| Hybrid (New) | H8_GrandHybrid_Dots8_OR_MomE1_TP8 | 87 | **63.2%** | 33.54% | 14.67% | 1.18 | -7.81% | 1.65x | +7.09% / -7.16% | 60.7% |

## Recent 2026 Bear/Chop (2026-01-01 to 2026-12-29)

| Era | Strategy | Trades | Net Win% | Total Net% | CAGR% | Sharpe | MaxDD% | PF | AvgWin / AvgLoss | Exp% |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|
| Benchmark | 0_NEPSE_Official_Index | 0 | — | -4.41% | -4.66% | -0.26 | -15.37% | — | — | 100% |
| Previous | P1_Dots_StrongBuy_Legacy | 28 | **71.4%** | 8.37% | 8.83% | 0.74 | -9.56% | 1.77x | +4.91% / -6.69% | 93.3% |
| Previous | P2_Dots_5_Strong_SSD70 | 23 | **73.9%** | 12.92% | 13.65% | 1.36 | -5.42% | 3.27x | +5.43% / -4.29% | 60.6% |
| Previous | P3_Dots_8_TierAB_SSD85 | 24 | **62.5%** | 4.51% | 4.75% | 0.49 | -7.89% | 1.4x | +5.92% / -6.49% | 64.5% |
| Previous | P4_Clean_SSD85_20d | 63 | **46%** | 3.31% | 3.48% | 0.38 | -8.79% | 1.43x | +3.76% / -2.21% | 52.2% |
| Previous | P5_StrategyLab_EMA20_50 | 69 | **34.8%** | -18.39% | -19.26% | -1.09 | -28.08% | 0.67x | +8.92% / -7.1% | 91.9% |
| Present (Dec 30) | C1_AlphaSniper_T1_Graham* | 31 | **45.2%** | 2.37% | 2.5% | 0.34 | -6.96% | 1.11x | +4.02% / -2.95% | 43.5% |
| Present (Dec 30) | C2_AlphaSniper_T2_QuietAlpha | 50 | **42%** | -13.52% | -14.18% | -1.14 | -21.59% | 0.57x | +4.67% / -5.63% | 61.8% |
| Present (Dec 30) | C3_AlphaSniper_T3_15D_SM13* | 18 | **72.2%** | 12.1% | 12.78% | 1.89 | -4.8% | 3.33x | +5.26% / -4.01% | 24% |
| Present (Dec 30) | C4_AlphaSniper_TripleTrack_20d* | 56 | **41.1%** | -17.21% | -18.03% | -1.15 | -25.38% | 0.54x | +5.11% / -6.38% | 65.7% |
| Present (Dec 30) | C5_AlphaSniper_Triple_NoBrCap_40d* | 56 | **39.3%** | -17.73% | -18.57% | -1.27 | -26.29% | 0.55x | +5.89% / -6.74% | 80.9% |
| Research (Today) | R1_MomRS67_BrokerE0_Hold60 | 17 | **41.2%** | 2.56% | 2.7% | 0.25 | -15.43% | 0.88x | +6.22% / -4.61% | 97.1% |
| Research (Today) | R2_MomRS67_BrokerE1_TP6_SL10 | 40 | **65%** | 13.5% | 14.26% | 1.22 | -7.74% | 2.28x | +5.17% / -4.15% | 91.8% |
| Research (Today) | R3_MomRS67_BrokerE0_TP6_SL10 | 49 | **65.3%** | 14.18% | 14.98% | 1.1 | -8.71% | 1.62x | +5.17% / -5.85% | 93.7% |
| Research (Today) | R4_MomRS67_BrokerE0_TP15_SL10 | 22 | **50%** | 10.2% | 10.76% | 0.87 | -10.67% | 1.83x | +9.33% / -4.99% | 96.1% |
| Hybrid (New) | H1_Dots8_Plus_Churn35 | 21 | **76.2%** | 9.55% | 10.07% | 0.94 | -7.17% | 2.41x | +5.28% / -7.13% | 60.5% |
| Hybrid (New) | H2_Dots8_Plus_NB3_10_Churn35 | 21 | **76.2%** | 9.55% | 10.07% | 0.94 | -7.17% | 2.41x | +5.28% / -7.13% | 60.5% |
| Hybrid (New) | H3_Dots8_Churn35_HighWR_TP6 | 32 | **71.9%** | 9.74% | 10.28% | 1.11 | -7.49% | 1.81x | +4.68% / -6.5% | 53.9% |
| Hybrid (New) | H4_Dots8_Churn35_TP10_SL8_Trail | 29 | **62.1%** | 3.93% | 4.14% | 0.43 | -11.4% | 1.27x | +5.76% / -7.27% | 55.2% |
| Hybrid (New) | H5_Dots5_Pullback985_Churn35 | 9 | **77.8%** | 4.86% | 5.12% | 0.93 | -2.6% | 3x | +5.51% / -6.76% | 14.1% |
| Hybrid (New) | H6_MomBrokerE0_FastGate_TP6 | 36 | **58.3%** | 5.77% | 6.08% | 0.62 | -10.14% | 1.41x | +5.39% / -5.07% | 66.4% |
| Hybrid (New) | H7_MomBrokerE0_FastGate_TP12_SL8 | 33 | **60.6%** | -0.72% | -0.76% | -0.02 | -10.79% | 0.95x | +3.73% / -5.55% | 59.9% |
| Hybrid (New) | H8_GrandHybrid_Dots8_OR_MomE1_TP8 | 32 | **59.4%** | 8.39% | 8.85% | 0.86 | -7.28% | 1.51x | +6.97% / -6.4% | 66.6% |
