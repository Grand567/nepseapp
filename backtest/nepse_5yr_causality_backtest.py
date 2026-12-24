#!/usr/bin/env python3
"""
NEPSE 5-Year Empirical Causality Backtest (2022–2026)
=====================================================

Tests which pre-rally footprints genuinely cause/predict upward stock moves across
~5 years of NEPSE floorsheet rollups (`proxy/data/broker_alltime/*.json`),
fundamental/sector metadata (`scrip_fundamentals`), and 1-year official OHLCV
parity (`daily_stock_summary` in `drabyashree_ledger.db`).

Modules:
  A. Single-Factor Daily Cross-Sectional IC (5d, 10d, 20d, 40d) + Newey-West HAC t-stat
  B. Simultaneous Multivariate Fama-MacBeth Cross-Sectional Regression (independent drivers)
  C. Pillar Alignment, Strategy Archetypes, & Broker Ablation
  D. Purged Expanding-Window Walk-Forward OOS Attribution (Pure-NumPy L2 Logit, 2024–2026)
  E. Pre-Rally Chronological Event Study (t-20..t-1), Bull/Bear & Yearly Stability,
     and 1-Year Official OHLCV Parity Check
"""

from __future__ import annotations

import glob
import json
import os
import re
import sqlite3
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd


ROOT_DIR = Path(r"c:\Users\Hp\Desktop\Software\nepse app")
ALLTIME_DIR = ROOT_DIR / "proxy" / "data" / "broker_alltime"
DB_PATH = ROOT_DIR / "proxy" / "data" / "drabyashree_ledger.db"
OUT_DIR = ROOT_DIR / "backtest" / "results_5yr_causality"
REPORT_PATH = ROOT_DIR / "backtest" / "FIVE_YEAR_CAUSALITY_REPORT.md"

EXCLUDED_SECTORS = {"Corporate Debenture", "Mutual Fund", "Promotor Share"}
NON_EQUITY_PATTERN = re.compile(r"(?:BD|D|B)\d{2,4}$|PO$|\d{2,4}$")


# ---------------------------------------------------------------------------
# 1. Data Loading & Common-Equity Filtering
# ---------------------------------------------------------------------------

def load_fundamentals(db_path: Path) -> pd.DataFrame:
    """Load latest fundamental/sector metadata per symbol from SQLite."""
    conn = sqlite3.connect(str(db_path))
    try:
        q = """
        SELECT UPPER(TRIM(symbol)) AS symbol,
               TRIM(sector) AS sector,
               public_float_kitta,
               paid_up_capital,
               promoter_share_pct,
               eps_ttm,
               roe_pct,
               fiscal_quarter,
               updated_at
        FROM scrip_fundamentals
        """
        df = pd.read_sql_query(q, conn)
    finally:
        conn.close()

    if df.empty:
        return df

    df["sector"] = df["sector"].replace({"Hydropower": "Hydro Power"})
    df = df.sort_values(["symbol", "updated_at"]).drop_duplicates(
        subset=["symbol"], keep="last"
    )
    return df.reset_index(drop=True)


def is_common_equity(symbol: str, sector: Optional[str]) -> bool:
    """Filter out debentures, mutual funds, and promoter shares."""
    if sector and sector in EXCLUDED_SECTORS:
        return False
    if NON_EQUITY_PATTERN.search(symbol):
        return False
    return True


def load_5yr_floorsheet_panel(
    alltime_dir: Path, fund_df: pd.DataFrame
) -> Tuple[pd.DataFrame, Dict[str, int]]:
    """
    Stream all equity JSON files in proxy/data/broker_alltime/*.json and extract
    daily OHLC-proxy (VWAP), volume, turnover, and broker microstructure signals.
    """
    sector_map = dict(zip(fund_df["symbol"], fund_df["sector"]))
    float_map = dict(zip(fund_df["symbol"], fund_df["public_float_kitta"]))

    json_files = sorted(
        f for f in glob.glob(str(alltime_dir / "*.json")) if not f.endswith(".gz")
    )
    if not json_files:
        raise FileNotFoundError(f"No JSON files found in {alltime_dir}")

    records: List[tuple] = []
    kept_syms: List[str] = []
    excluded_syms: List[str] = []

    for fpath in json_files:
        sym = os.path.basename(fpath)[:-5].strip().upper()
        sector = sector_map.get(sym, "Unknown")
        if not is_common_equity(sym, sector):
            excluded_syms.append(sym)
            continue
        kept_syms.append(sym)
        pub_float = float_map.get(sym, np.nan)

        with open(fpath, "r", encoding="utf-8") as fh:
            payload = json.load(fh)

        rollup = payload.get("dailyRollup") or {}
        for dt_str, bmap in rollup.items():
            if not bmap:
                continue

            total_buy_qty = 0.0
            total_buy_amt = 0.0
            total_trades = 0
            unique_buyers = 0
            unique_sellers = 0
            overlap_qty = 0.0

            buy_qtys: List[float] = []
            net_qtys: List[float] = []
            pos_nets: List[Tuple[float, float, float]] = []  # (net_qty, buy_qty, buy_amt)
            neg_nets: List[float] = []
            broker_avg_prices: List[float] = []

            for arr in bmap.values():
                # arr = [buy_qty, sell_qty, buy_amt, sell_amt, buy_trades]
                bq = float(arr[0] or 0.0)
                sq = float(arr[1] or 0.0)
                ba = float(arr[2] or 0.0)
                sa = float(arr[3] or 0.0)
                tr = int(arr[4] or 0) if len(arr) > 4 else 0

                if bq > 0.0:
                    unique_buyers += 1
                    buy_qtys.append(bq)
                if sq > 0.0:
                    unique_sellers += 1

                total_buy_qty += bq
                total_buy_amt += ba
                total_trades += tr
                overlap_qty += bq if bq < sq else sq

                nq = bq - sq
                net_qtys.append(nq)
                if nq > 0.0:
                    pos_nets.append((nq, bq, ba))
                elif nq < 0.0:
                    neg_nets.append(-nq)

                tot_q = bq + sq
                tot_a = ba + sa
                if tot_q > 0.0 and tot_a > 0.0:
                    broker_avg_prices.append(tot_a / tot_q)

            if total_buy_qty <= 0.0 or total_buy_amt <= 0.0:
                continue

            vwap = total_buy_amt / total_buy_qty
            avg_trade_qty = (total_buy_qty / total_trades) if total_trades > 0 else np.nan
            denom_u = unique_buyers + unique_sellers
            broker_asymmetry = (
                (unique_sellers - unique_buyers) / denom_u if denom_u > 0 else np.nan
            )
            broker_overlap_ratio = overlap_qty / total_buy_qty

            buy_qtys.sort(reverse=True)
            top3_buy_conc = sum(buy_qtys[:3]) / total_buy_qty

            pos_nets.sort(key=lambda x: x[0], reverse=True)
            top1_net_accum = (pos_nets[0][0] / total_buy_qty) if pos_nets else 0.0
            top5_net_buy_qty = sum(x[0] for x in pos_nets[:5])
            neg_nets.sort(reverse=True)
            top5_net_sell_qty = sum(neg_nets[:5])
            top5_net_accum_ratio = (top5_net_buy_qty - top5_net_sell_qty) / total_buy_qty

            top5_buy_q_sum = sum(x[1] for x in pos_nets[:5] if x[1] > 0.0)
            top5_buy_a_sum = sum(x[2] for x in pos_nets[:5] if x[1] > 0.0)
            if top5_buy_q_sum > 0.0 and vwap > 0.0:
                top5_buyer_vwap_prem = (top5_buy_a_sum / top5_buy_q_sum) / vwap - 1.0
            else:
                top5_buyer_vwap_prem = 0.0

            if len(broker_avg_prices) >= 2 and vwap > 0.0:
                broker_price_disp = (
                    max(broker_avg_prices) - min(broker_avg_prices)
                ) / vwap
            else:
                broker_price_disp = 0.0

            records.append(
                (
                    dt_str,
                    sym,
                    sector,
                    pub_float,
                    vwap,
                    total_buy_qty,
                    total_buy_amt,
                    total_trades,
                    avg_trade_qty,
                    unique_buyers,
                    unique_sellers,
                    broker_asymmetry,
                    broker_overlap_ratio,
                    top3_buy_conc,
                    top1_net_accum,
                    top5_net_accum_ratio,
                    top5_buyer_vwap_prem,
                    broker_price_disp,
                )
            )

    cols = [
        "date",
        "symbol",
        "sector",
        "public_float_kitta",
        "price",
        "volume",
        "turnover",
        "trades",
        "avg_trade_qty",
        "unique_buyers",
        "unique_sellers",
        "broker_asymmetry",
        "broker_overlap_ratio",
        "top3_buy_conc",
        "top1_net_accum_ratio",
        "top5_net_accum_ratio",
        "top5_buyer_vwap_prem",
        "broker_price_disp",
    ]
    panel = pd.DataFrame.from_records(records, columns=cols)
    panel["date"] = pd.to_datetime(panel["date"], errors="coerce").dt.normalize()
    panel = panel.dropna(subset=["date", "price", "volume"])
    panel = panel.sort_values(["symbol", "date"], kind="mergesort").reset_index(drop=True)

    meta = {
        "total_files": len(json_files),
        "kept_equities": len(kept_syms),
        "excluded_non_equities": len(excluded_syms),
        "sample_excluded": excluded_syms[:12],
    }
    return panel, meta


# ---------------------------------------------------------------------------
# 2. Leakage-Free 5-Pillar Features & Market-Calendar Labels
# ---------------------------------------------------------------------------

PILLAR_FEATURES: Dict[str, List[str]] = {
    "Price Structure": [
        "dist_from_60d_high",
        "vcp_vol_tightness",
        "vcp_disp_tightness",
        "close_vs_ma20",
        "close_vs_ma50",
        "above_ma50",
        "ret_5d",
        "ret_20d",
        "ret_60d",
    ],
    "Volume & Liquidity": [
        "rvol_20d",
        "vol_expansion_5v30",
        "log_turnover_20d",
        "float_turnover_5d",
    ],
    "Broker / Floorsheet": [
        "top5_net_accum_1d",
        "accum_5d",
        "accum_10d",
        "accum_20d",
        "clean_accum_5d",
        "clean_accum_10d",
        "accum_persistence_10d",
        "top1_whale_5d",
        "asymmetry_5d",
        "top3_conc_5d",
        "ticket_size_z",
        "broker_overlap_ratio",
        "buyer_vwap_prem_5d",
    ],
    "Relative Strength": [
        "rs_20d",
        "rs_60d",
        "rs_dist_60d_high",
    ],
    "Sector Rotation": [
        "sector_ret_10d",
        "sector_ret_20d",
        "stock_vs_sector_20d",
    ],
}

MULTIVARIATE_FACTORS: List[str] = [
    "dist_from_60d_high",
    "vcp_vol_tightness",
    "ret_5d",
    "rvol_20d",
    "log_turnover_20d",
    "clean_accum_10d",
    "accum_persistence_10d",
    "asymmetry_5d",
    "top1_whale_5d",
    "ticket_size_z",
    "broker_overlap_ratio",
    "buyer_vwap_prem_5d",
    "rs_20d",
    "sector_ret_20d",
]


def build_features_and_labels(
    panel: pd.DataFrame,
    horizons: Tuple[int, ...] = (5, 10, 20, 40),
    primary_horizon: int = 20,
    rally_threshold: float = 0.15,
    min_turnover_20d: float = 2_000_000.0,
    roundtrip_cost: float = 0.008,
    max_exit_stale_days: int = 3,
) -> Tuple[pd.DataFrame, Dict[str, object]]:
    """Compute backward-looking 5-pillar features and market-calendar forward labels."""
    df = panel.sort_values(["symbol", "date"], kind="mergesort").reset_index(drop=True).copy()

    market_dates = np.sort(df["date"].dropna().unique())
    date_to_idx = pd.Series(
        np.arange(len(market_dates), dtype=np.int64), index=market_dates
    )
    df["mkt_day_idx"] = df["date"].map(date_to_idx).astype(np.int64)

    df["ret_1d"] = df.groupby("symbol", sort=False)["price"].pct_change()

    pre_abs = df.loc[df["date"] < pd.Timestamp("2026-04-01"), "ret_1d"].abs().dropna()
    post_abs = df.loc[df["date"] >= pd.Timestamp("2026-04-01"), "ret_1d"].abs().dropna()
    p999_pre = float(pre_abs.quantile(0.999)) if len(pre_abs) else np.nan
    p999_post = float(post_abs.quantile(0.999)) if len(post_abs) else np.nan

    # Adaptive gap threshold if 15% circuit regime appears post-2026-04-01
    post_thresh = 0.165 if (np.isfinite(p999_post) and p999_post > 0.125) else 0.125
    gap_thresh = np.where(df["date"] >= pd.Timestamp("2026-04-01"), post_thresh, 0.125)
    df["is_corp_action_gap"] = df["ret_1d"].abs().fillna(0.0) > gap_thresh

    # Proxy for upper-circuit lock where execution at day t close/vwap is blocked
    circuit_thresh = np.where(
        (df["date"] >= pd.Timestamp("2026-04-01")) & (post_thresh > 0.125),
        0.140,
        0.092,
    )
    df["is_upper_circuit_proxy"] = df["ret_1d"].fillna(0.0) >= circuit_thresh

    # Equal-weight market proxy & bull/bear regime
    mkt_ret = (
        df.loc[~df["is_corp_action_gap"]]
        .groupby("date")["ret_1d"]
        .median()
        .reindex(market_dates)
        .fillna(0.0)
        .rename("mkt_ret_1d")
    )
    df = df.merge(mkt_ret, on="date", how="left")
    df["mkt_ret_1d"] = df["mkt_ret_1d"].fillna(0.0)

    mkt_idx = (1.0 + mkt_ret).cumprod().rename("mkt_idx")
    mkt_ma50 = mkt_idx.rolling(50, min_periods=25).mean().rename("mkt_ma50")
    mkt_regime_df = pd.DataFrame(
        {
            "date": market_dates,
            "mkt_idx": mkt_idx.values,
            "is_bull_regime": (mkt_idx > mkt_ma50).values,
        }
    )
    df = df.merge(mkt_regime_df, on="date", how="left")
    mkt_idx_by_day = pd.Series(
        mkt_idx.values, index=np.arange(len(market_dates), dtype=np.int64)
    )

    g = df.groupby("symbol", group_keys=False)

    # ---- Pillar 1: Price Structure & Trend / Reversion ----
    df["high_60d"] = g["price"].transform(lambda s: s.rolling(60, min_periods=20).max())
    df["dist_from_60d_high"] = df["price"] / df["high_60d"] - 1.0
    df["ma20"] = g["price"].transform(lambda s: s.rolling(20, min_periods=10).mean())
    df["ma50"] = g["price"].transform(lambda s: s.rolling(50, min_periods=25).mean())
    df["above_ma50"] = (df["price"] > df["ma50"]).astype(float)
    df["close_vs_ma20"] = df["price"] / df["ma20"] - 1.0
    df["close_vs_ma50"] = df["price"] / df["ma50"] - 1.0

    df["ret_5d"] = g["price"].pct_change(5)
    df["ret_20d"] = g["price"].pct_change(20)
    df["ret_60d"] = g["price"].pct_change(60)
    # Mask backward returns if a corp-action gap occurred inside lookback
    gap_f = df["is_corp_action_gap"].astype(float)
    gap_5 = g["is_corp_action_gap"].transform(lambda s: s.rolling(5, min_periods=1).max()).fillna(0).astype(bool)
    gap_20 = g["is_corp_action_gap"].transform(lambda s: s.rolling(20, min_periods=1).max()).fillna(0).astype(bool)
    gap_60 = g["is_corp_action_gap"].transform(lambda s: s.rolling(60, min_periods=1).max()).fillna(0).astype(bool)
    df.loc[gap_5, "ret_5d"] = np.nan
    df.loc[gap_20, "ret_20d"] = np.nan
    df.loc[gap_60, "ret_60d"] = np.nan

    clean_ret_1d = df["ret_1d"].where(~df["is_corp_action_gap"])
    df["_clean_ret_1d"] = clean_ret_1d
    cg = df.groupby("symbol", group_keys=False)["_clean_ret_1d"]
    std_10 = cg.transform(lambda s: s.rolling(10, min_periods=5).std())
    std_40 = cg.transform(lambda s: s.rolling(40, min_periods=20).std())
    df["vcp_vol_tightness"] = -(std_10 / std_40.replace(0, np.nan))

    disp_10 = g["broker_price_disp"].transform(lambda s: s.rolling(10, min_periods=5).mean())
    disp_40 = g["broker_price_disp"].transform(lambda s: s.rolling(40, min_periods=20).mean())
    df["vcp_disp_tightness"] = -(disp_10 / disp_40.replace(0, np.nan))

    # ---- Pillar 2: Volume, Liquidity & Float Rotation ----
    med_vol_20 = g["volume"].transform(lambda s: s.rolling(20, min_periods=10).median())
    df["rvol_20d"] = np.log1p((df["volume"] / med_vol_20.replace(0, np.nan)).clip(0, 50))
    vol_5 = g["volume"].transform(lambda s: s.rolling(5, min_periods=3).mean())
    vol_30 = g["volume"].transform(lambda s: s.rolling(30, min_periods=15).mean())
    df["vol_expansion_5v30"] = np.log1p((vol_5 / vol_30.replace(0, np.nan)).clip(0, 20))
    df["turnover_20d_avg"] = g["turnover"].transform(lambda s: s.rolling(20, min_periods=10).mean())
    df["log_turnover_20d"] = np.log1p(df["turnover_20d_avg"].clip(lower=0.0))

    vol_5_sum = g["volume"].transform(lambda s: s.rolling(5, min_periods=3).sum())
    valid_float = df["public_float_kitta"].where(df["public_float_kitta"] > 0)
    df["float_turnover_5d"] = np.log1p((vol_5_sum / valid_float).clip(0, 1.0))

    # ---- Pillar 3: Broker / Floorsheet Microstructure ----
    df["top5_net_accum_1d"] = df["top5_net_accum_ratio"]
    df["accum_5d"] = g["top5_net_accum_ratio"].transform(lambda s: s.rolling(5, min_periods=3).mean())
    df["accum_10d"] = g["top5_net_accum_ratio"].transform(lambda s: s.rolling(10, min_periods=5).mean())
    df["accum_20d"] = g["top5_net_accum_ratio"].transform(lambda s: s.rolling(20, min_periods=10).mean())
    df["clean_accum_5d"] = df["accum_5d"] * (1.0 - df["broker_overlap_ratio"].clip(0, 1))
    df["clean_accum_10d"] = df["accum_10d"] * (1.0 - df["broker_overlap_ratio"].clip(0, 1))

    df["_pos_accum_day"] = (df["top5_net_accum_ratio"] > 0.0).astype(float)
    df["accum_persistence_10d"] = df.groupby("symbol", group_keys=False)[
        "_pos_accum_day"
    ].transform(lambda s: s.rolling(10, min_periods=5).mean())

    df["top1_whale_5d"] = g["top1_net_accum_ratio"].transform(lambda s: s.rolling(5, min_periods=3).mean())
    df["asymmetry_5d"] = g["broker_asymmetry"].transform(lambda s: s.rolling(5, min_periods=3).mean())
    df["top3_conc_5d"] = g["top3_buy_conc"].transform(lambda s: s.rolling(5, min_periods=3).mean())

    qty_mean_30 = g["avg_trade_qty"].transform(lambda s: s.rolling(30, min_periods=15).mean())
    qty_std_30 = g["avg_trade_qty"].transform(lambda s: s.rolling(30, min_periods=15).std())
    df["ticket_size_z"] = (
        (df["avg_trade_qty"] - qty_mean_30) / qty_std_30.replace(0, np.nan)
    ).clip(-5, 5)

    df["buyer_vwap_prem_5d"] = (
        g["top5_buyer_vwap_prem"].transform(lambda s: s.rolling(5, min_periods=3).mean())
    ).clip(-0.05, 0.05)

    # ---- Pillar 4: Relative Strength ----
    df["rs_ratio"] = df["price"] / df["mkt_idx"]
    df["rs_20d"] = g["rs_ratio"].pct_change(20)
    df["rs_60d"] = g["rs_ratio"].pct_change(60)
    df.loc[gap_20, "rs_20d"] = np.nan
    df.loc[gap_60, "rs_60d"] = np.nan
    rs_high_60 = g["rs_ratio"].transform(lambda s: s.rolling(60, min_periods=20).max())
    df["rs_dist_60d_high"] = df["rs_ratio"] / rs_high_60 - 1.0

    # ---- Pillar 5: Sector Rotation (Leave-One-Out Peer Mean) ----
    valid_sec = df["sector"].notna() & (df["sector"] != "Unknown") & clean_ret_1d.notna()
    sec_stats = (
        df.loc[valid_sec]
        .groupby(["date", "sector"])["_clean_ret_1d"]
        .agg(_sec_sum="sum", _sec_cnt="count")
        .reset_index()
    )
    df = df.merge(sec_stats, on=["date", "sector"], how="left")
    own_valid = valid_sec & (df["_sec_cnt"] >= 5)
    other_valid = (~valid_sec) & (df["sector"] != "Unknown") & (df["_sec_cnt"] >= 4)

    loo_sec_ret = np.full(len(df), np.nan, dtype=float)
    loo_sec_ret[own_valid.to_numpy()] = (
        df.loc[own_valid, "_sec_sum"].to_numpy()
        - df.loc[own_valid, "_clean_ret_1d"].to_numpy()
    ) / (df.loc[own_valid, "_sec_cnt"].to_numpy() - 1.0)
    loo_sec_ret[other_valid.to_numpy()] = (
        df.loc[other_valid, "_sec_sum"].to_numpy()
        / df.loc[other_valid, "_sec_cnt"].to_numpy()
    )
    df["_log_loo_sec"] = np.log1p(np.clip(loo_sec_ret, -0.5, 0.5))
    sg = df.groupby("symbol", group_keys=False)["_log_loo_sec"]
    df["sector_ret_10d"] = np.expm1(
        sg.transform(lambda s: s.rolling(10, min_periods=5).sum())
    )
    df["sector_ret_20d"] = np.expm1(
        sg.transform(lambda s: s.rolling(20, min_periods=10).sum())
    )
    df["stock_vs_sector_20d"] = df["ret_20d"] - df["sector_ret_20d"]

    df = df.drop(
        columns=["_clean_ret_1d", "_pos_accum_day", "_sec_sum", "_sec_cnt", "_log_loo_sec"]
    )

    # ---- Market-Calendar Forward Labels ----
    df["gap_cumsum"] = df.groupby("symbol", sort=False)["is_corp_action_gap"].cumsum().astype(np.int64)
    df["_orig_idx"] = np.arange(len(df), dtype=np.int64)

    right_sorted = (
        df[["symbol", "mkt_day_idx", "price", "gap_cumsum"]]
        .rename(
            columns={
                "mkt_day_idx": "exit_mkt_idx",
                "price": "exit_price",
                "gap_cumsum": "exit_gap_cumsum",
            }
        )
        .sort_values("exit_mkt_idx", kind="mergesort")
    )

    for h in sorted(set(list(horizons) + [primary_horizon])):
        left_h = pd.DataFrame(
            {
                "_orig_idx": df["_orig_idx"].values,
                "symbol": df["symbol"].values,
                "target_mkt_idx": (df["mkt_day_idx"] + h).astype(np.int64),
            }
        ).sort_values("target_mkt_idx", kind="mergesort")

        merged = pd.merge_asof(
            left_h,
            right_sorted,
            left_on="target_mkt_idx",
            right_on="exit_mkt_idx",
            by="symbol",
            direction="forward",
            tolerance=max_exit_stale_days,
        ).sort_values("_orig_idx", kind="mergesort")

        exit_price = merged["exit_price"].to_numpy(dtype=float)
        exit_mkt_idx = merged["exit_mkt_idx"].to_numpy(dtype=float)
        exit_gap_cumsum = merged["exit_gap_cumsum"].to_numpy(dtype=float)

        valid_exit = np.isfinite(exit_price) & np.isfinite(exit_mkt_idx)
        gap_in_window = np.where(
            valid_exit, (exit_gap_cumsum - df["gap_cumsum"].to_numpy()) > 0, True
        )
        valid_label = valid_exit & (~gap_in_window)

        exit_mkt_val = (
            pd.Series(exit_mkt_idx).map(mkt_idx_by_day).to_numpy(dtype=float)
        )
        raw_ret = exit_price / df["price"].to_numpy(dtype=float) - 1.0 - roundtrip_cost
        mkt_fwd = exit_mkt_val / df["mkt_idx"].to_numpy(dtype=float) - 1.0

        df[f"fwd_ret_{h}d"] = np.where(valid_label, raw_ret, np.nan)
        df[f"fwd_excess_{h}d"] = np.where(valid_label, raw_ret - mkt_fwd, np.nan)
        df[f"fwd_exit_mkt_idx_{h}d"] = np.where(valid_label, exit_mkt_idx, np.nan)

    df = df.drop(columns=["_orig_idx", "gap_cumsum"])

    df["is_big_rally"] = (df[f"fwd_ret_{primary_horizon}d"] >= rally_threshold).astype(float)
    df.loc[df[f"fwd_ret_{primary_horizon}d"].isna(), "is_big_rally"] = np.nan

    df["is_liquid"] = (df["turnover_20d_avg"] >= min_turnover_20d).fillna(False)
    df["is_eligible"] = df["is_liquid"] & (~df["is_upper_circuit_proxy"].fillna(False))

    diag = {
        "p999_abs_ret_pre_apr2026": round(p999_pre, 4),
        "p999_abs_ret_post_apr2026": round(p999_post, 4),
        "post_apr2026_gap_threshold": post_thresh,
        "corp_action_gaps_flagged": int(df["is_corp_action_gap"].sum()),
        "upper_circuit_proxies_flagged": int(df["is_upper_circuit_proxy"].sum()),
        "market_sessions": len(market_dates),
    }
    return df, diag


# ---------------------------------------------------------------------------
# 3. Statistical Helpers & Empirical Modules
# ---------------------------------------------------------------------------

def newey_west_tstat(values: np.ndarray, max_lag: int) -> float:
    """Bartlett-kernel Newey-West HAC t-statistic for overlapping daily series."""
    arr = np.asarray(values, dtype=float)
    arr = arr[np.isfinite(arr)]
    n = len(arr)
    if n < 2:
        return np.nan
    mean = float(arr.mean())
    xc = arr - mean
    gamma_0 = float(np.dot(xc, xc) / n)
    L = min(max(int(max_lag), 0), n - 1)
    lr_var = gamma_0
    for k in range(1, L + 1):
        weight = 1.0 - k / (L + 1.0)
        gamma_k = float(np.dot(xc[k:], xc[:-k]) / n)
        lr_var += 2.0 * weight * gamma_k
    if not np.isfinite(lr_var) or lr_var <= 0.0:
        lr_var = gamma_0
    if not np.isfinite(lr_var) or lr_var <= 0.0:
        return 0.0
    return float(mean / np.sqrt(lr_var / n))


def _daily_spearman_ics(sub: pd.DataFrame, feat: str, target: str) -> pd.Series:
    """Vectorized daily cross-sectional Spearman rank IC across sorted dates."""
    if sub.empty:
        return pd.Series(dtype=float)
    cnt = sub.groupby("date", sort=False)[feat].transform("count")
    work = sub.loc[cnt >= 15, ["date", feat, target]].copy()
    if work.empty:
        return pd.Series(dtype=float)

    rx = work.groupby("date", sort=False)[feat].rank(method="average")
    ry = work.groupby("date", sort=False)[target].rank(method="average")
    dx = rx - rx.groupby(work["date"], sort=False).transform("mean")
    dy = ry - ry.groupby(work["date"], sort=False).transform("mean")

    work["_xy"] = dx * dy
    work["_x2"] = dx * dx
    work["_y2"] = dy * dy

    agg = work.groupby("date", sort=True)[["_xy", "_x2", "_y2"]].sum()
    nu = work.groupby("date", sort=True)[feat].nunique()
    valid = (nu > 3) & (agg["_x2"] > 0.0) & (agg["_y2"] > 0.0)
    if not valid.any():
        return pd.Series(dtype=float)
    agg = agg.loc[valid]
    return (agg["_xy"] / np.sqrt(agg["_x2"] * agg["_y2"])).dropna()


def compute_ic_table(
    df: pd.DataFrame, horizons: Tuple[int, ...] = (5, 10, 20, 40)
) -> pd.DataFrame:
    """Module A: Daily cross-sectional Spearman IC & Q5-Q1 spreads across horizons."""
    elig = df[df["is_eligible"]] if "is_eligible" in df.columns else df
    rows = []
    for h in horizons:
        target = f"fwd_excess_{h}d"
        raw_col = f"fwd_ret_{h}d"
        for pillar, feats in PILLAR_FEATURES.items():
            for feat in feats:
                sub = elig[["date", feat, target, raw_col, "is_big_rally"]].dropna()
                if sub.empty:
                    continue

                ics = _daily_spearman_ics(sub, feat, target)
                if len(ics) < 30:
                    continue

                cnt = sub.groupby("date", sort=False)[feat].transform("count")
                sub_q = sub.loc[cnt >= 15].copy()
                nu = sub_q.groupby("date", sort=False)[feat].transform("nunique")
                sub_q = sub_q.loc[nu >= 5].copy()
                if sub_q.empty:
                    continue
                pct_rank = sub_q.groupby("date", sort=False)[feat].rank(pct=True)
                q_top = (
                    sub_q.loc[pct_rank > 0.80]
                    .groupby("date", sort=True)
                    .agg(t_exc=(target, "mean"), t_raw=(raw_col, "mean"), t_hit=("is_big_rally", "mean"))
                )
                q_bot = (
                    sub_q.loc[pct_rank <= 0.20]
                    .groupby("date", sort=True)
                    .agg(b_exc=(target, "mean"), b_hit=("is_big_rally", "mean"))
                )
                q_joined = q_top.join(q_bot, how="inner")
                if q_joined.empty:
                    continue

                ic_arr = ics.to_numpy(dtype=float)
                mean_ic = float(ic_arr.mean())
                std_ic = float(ic_arr.std(ddof=1))
                ic_t_naive = (
                    mean_ic / (std_ic / np.sqrt(len(ic_arr))) if std_ic > 0 else 0.0
                )
                ic_t_nw = newey_west_tstat(ic_arr, max_lag=max(h - 1, 1))

                rows.append(
                    {
                        "horizon": h,
                        "pillar": pillar,
                        "feature": feat,
                        "mean_daily_ic": round(mean_ic, 4),
                        "ic_tstat_nw": round(ic_t_nw, 2),
                        "ic_tstat_naive": round(ic_t_naive, 2),
                        "q5_minus_q1_excess_%": round(
                            float((q_joined["t_exc"] - q_joined["b_exc"]).mean()) * 100, 2
                        ),
                        "q5_avg_net_ret_%": round(float(q_joined["t_raw"].mean()) * 100, 2),
                        "q5_rally_rate_%": round(float(q_joined["t_hit"].mean()) * 100, 2),
                        "q1_rally_rate_%": round(float(q_joined["b_hit"].mean()) * 100, 2),
                        "valid_days": len(ic_arr),
                    }
                )
    return pd.DataFrame(rows).sort_values(
        ["horizon", "mean_daily_ic"], ascending=[True, False]
    )


def compute_fama_macbeth(
    df: pd.DataFrame, horizon: int = 20, min_obs_per_day: int = 40
) -> pd.DataFrame:
    """
    Module B: Simultaneous multivariate Fama-MacBeth cross-sectional OLS
    of fwd_excess_{horizon}d on standardized factors each trading day.
    """
    elig = df[df["is_eligible"]] if "is_eligible" in df.columns else df
    target = f"fwd_excess_{horizon}d"
    cols = ["date", target] + MULTIVARIATE_FACTORS
    sub = elig[cols].dropna().copy()

    beta_rows: List[np.ndarray] = []
    for _, grp in sub.groupby("date", sort=True):
        if len(grp) < min_obs_per_day:
            continue
        X = grp[MULTIVARIATE_FACTORS].to_numpy(dtype=float)
        # Winsorize & cross-sectionally standardize each factor
        med = np.median(X, axis=0)
        std = X.std(axis=0, ddof=1)
        if np.any(std <= 1e-12) or not np.all(np.isfinite(std)):
            continue
        Xz = np.clip((X - X.mean(axis=0)) / std, -3.5, 3.5)
        X_design = np.column_stack([np.ones(len(Xz)), Xz])
        y = grp[target].to_numpy(dtype=float)
        beta, _, _, _ = np.linalg.lstsq(X_design, y, rcond=None)
        beta_rows.append(beta[1:])

    if not beta_rows:
        return pd.DataFrame()

    B = np.vstack(beta_rows)
    out = []
    for idx, feat in enumerate(MULTIVARIATE_FACTORS):
        series = B[:, idx]
        mean_b = float(series.mean())
        t_nw = newey_west_tstat(series, max_lag=max(horizon - 1, 1))
        out.append(
            {
                "feature": feat,
                "mean_slope_bps_per_1sd": round(mean_b * 10_000, 2),
                "fm_tstat_nw": round(t_nw, 2),
                "pct_days_positive": round(float((series > 0).mean()) * 100, 1),
                "valid_days": len(series),
            }
        )
    return pd.DataFrame(out).sort_values("fm_tstat_nw", ascending=False)


def compute_pillar_regimes_and_ablation(
    df: pd.DataFrame, horizon: int = 20
) -> pd.DataFrame:
    """
    Module C: Compare individual pillars, broker ablation, and specific trading
    archetypes (Stealth Tight Base vs High-Volume Breakout vs Overextended Chasing).
    """
    work = df[df["is_eligible"]].copy() if "is_eligible" in df.columns else df.copy()
    target_ret = f"fwd_ret_{horizon}d"
    target_exc = f"fwd_excess_{horizon}d"

    # Compute daily cross-sectional percentile ranks for key sub-signals
    rank_cols = [
        "dist_from_60d_high",
        "vcp_vol_tightness",
        "ret_5d",
        "rvol_20d",
        "log_turnover_20d",
        "clean_accum_10d",
        "accum_persistence_10d",
        "asymmetry_5d",
        "rs_20d",
        "rs_dist_60d_high",
        "sector_ret_20d",
    ]
    for c in rank_cols:
        work[f"_pct_{c}"] = work.groupby("date")[c].rank(pct=True)

    # Composite pillar scores
    work["P_Price_Trend"] = (
        work["_pct_dist_from_60d_high"] + work["_pct_vcp_vol_tightness"]
    ) / 2.0
    work["P_Price_Pullback"] = (
        (1.0 - work["_pct_ret_5d"]) + work["_pct_vcp_vol_tightness"]
    ) / 2.0
    work["P_Volume"] = work["_pct_rvol_20d"]
    work["P_Broker"] = (
        work["_pct_clean_accum_10d"]
        + work["_pct_accum_persistence_10d"]
        + work["_pct_asymmetry_5d"]
    ) / 3.0
    work["P_RS"] = (work["_pct_rs_20d"] + work["_pct_rs_dist_60d_high"]) / 2.0
    work["P_Sector"] = work["_pct_sector_ret_20d"]

    sub = work.dropna(subset=[target_ret, target_exc, "is_big_rally"]).copy()

    regimes = {
        "Baseline (All Eligible Liquid Equities)": pd.Series(True, index=sub.index),
        "Price Structure Trend Only (Top 30%)": sub["P_Price_Trend"] >= 0.70,
        "Low 5d Return + Tight Vol (Pullback Base Top 30%)": sub["P_Price_Pullback"] >= 0.70,
        "Relative Volume Surge Only (Top 30%)": sub["P_Volume"] >= 0.70,
        "Broker Accumulation Only (Top 30%)": sub["P_Broker"] >= 0.70,
        "Relative Strength Only (Top 30%)": sub["P_RS"] >= 0.70,
        "Sector Momentum Only (Top 30%)": sub["P_Sector"] >= 0.70,
        "Non-Broker 3 Pillars (PriceTrend + Vol + RS >=70%)": (
            (sub["P_Price_Trend"] >= 0.70)
            & (sub["P_Volume"] >= 0.70)
            & (sub["P_RS"] >= 0.70)
        ),
        "Non-Broker 4 Pillars (+ Sector >=70%)": (
            (sub["P_Price_Trend"] >= 0.70)
            & (sub["P_Volume"] >= 0.70)
            & (sub["P_RS"] >= 0.70)
            & (sub["P_Sector"] >= 0.70)
        ),
        "ALL 5 Pillars (+ Broker >=70%)": (
            (sub["P_Price_Trend"] >= 0.70)
            & (sub["P_Volume"] >= 0.70)
            & (sub["P_RS"] >= 0.70)
            & (sub["P_Sector"] >= 0.70)
            & (sub["P_Broker"] >= 0.70)
        ),
        "Archetype: Stealth Tight Base + Broker Accum (No Spike Yet)": (
            (sub["P_Price_Pullback"] >= 0.70)
            & (sub["P_Broker"] >= 0.70)
            & (sub["_pct_rvol_20d"] <= 0.60)
        ),
        "Archetype: Broker Accum + Leading Sector + Tight Vol": (
            (sub["P_Broker"] >= 0.70)
            & (sub["P_Sector"] >= 0.65)
            & (sub["_pct_vcp_vol_tightness"] >= 0.60)
        ),
        "Trap Check: Chasing Hot 5d Spike (Top 20% ret_5d + Top 20% RVOL)": (
            (sub["_pct_ret_5d"] >= 0.80) & (sub["_pct_rvol_20d"] >= 0.80)
        ),
    }

    rows = []
    for label, mask in regimes.items():
        s = sub[mask]
        rows.append(
            {
                "regime": label,
                "observations": len(s),
                "avg_fwd_net_ret_%": round(float(s[target_ret].mean()) * 100, 2)
                if len(s)
                else np.nan,
                "avg_fwd_excess_ret_%": round(float(s[target_exc].mean()) * 100, 2)
                if len(s)
                else np.nan,
                "rally_hit_rate_%": round(float(s["is_big_rally"].mean()) * 100, 2)
                if len(s)
                else np.nan,
            }
        )
    return pd.DataFrame(rows)


def _fit_l2_logit_irls(
    X: np.ndarray, y: np.ndarray, l2_lambda: float = 10.0, max_iter: int = 30
) -> np.ndarray:
    """Pure-NumPy balanced-weight L2-regularized Logistic Regression via IRLS."""
    n, p = X.shape
    n_pos = max(int((y == 1).sum()), 1)
    n_neg = max(int((y == 0).sum()), 1)
    w = np.where(y == 1, n / (2.0 * n_pos), n / (2.0 * n_neg))

    Xd = np.column_stack([np.ones(n), X])
    reg_vec = np.concatenate([[0.0], np.full(p, l2_lambda)])
    beta = np.zeros(p + 1, dtype=float)

    for _ in range(max_iter):
        z = np.clip(Xd @ beta, -30.0, 30.0)
        prob = 1.0 / (1.0 + np.exp(-z))
        grad = Xd.T @ (w * (prob - y)) + reg_vec * beta
        wt = w * prob * (1.0 - prob) + 1e-12
        hess = (Xd * wt[:, None]).T @ Xd + np.diag(reg_vec)
        step = np.linalg.solve(hess, grad)
        beta -= step
        if np.max(np.abs(step)) < 1e-6:
            break
    return beta


def _predict_logit_proba(X: np.ndarray, beta: np.ndarray) -> np.ndarray:
    Xd = np.column_stack([np.ones(len(X)), X])
    z = np.clip(Xd @ beta, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-z))


def _roc_auc_exact(y_true: np.ndarray, y_score: np.ndarray) -> float:
    n_pos = int((y_true == 1).sum())
    n_neg = int((y_true == 0).sum())
    if n_pos == 0 or n_neg == 0:
        return np.nan
    ranks = pd.Series(y_score).rank(method="average").to_numpy(dtype=float)
    pos_rank_sum = ranks[y_true == 1].sum()
    return float((pos_rank_sum - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg))


def compute_walkforward_purged_oos(
    df: pd.DataFrame, horizon: int = 20
) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """
    Module D: Expanding-window purged walk-forward OOS classification (pure NumPy L2 Logit)
    testing out-of-sample years 2024, 2025, 2026.
    """
    elig = df[df["is_eligible"]] if "is_eligible" in df.columns else df
    feats = MULTIVARIATE_FACTORS
    exit_col = f"fwd_exit_mkt_idx_{horizon}d"
    sub = elig[["date", "mkt_day_idx", exit_col, "is_big_rally"] + feats].dropna().copy()
    sub["year"] = sub["date"].dt.year
    years = sorted(sub["year"].unique())

    rng = np.random.default_rng(42)
    imp_records = []
    year_records = []

    for test_year in years[2:]:
        test = sub[sub["year"] == test_year]
        if test.empty:
            continue
        first_test_idx = test["mkt_day_idx"].min()
        # Strict purge: exclude any training sample whose forward exit reaches test_year
        train = sub[(sub["year"] < test_year) & (sub[exit_col] < first_test_idx)]
        if (
            len(train) < 500
            or len(test) < 200
            or train["is_big_rally"].nunique() < 2
            or test["is_big_rally"].nunique() < 2
        ):
            continue

        X_tr = train[feats].to_numpy(dtype=float)
        y_tr = train["is_big_rally"].to_numpy(dtype=int)
        X_te = test[feats].to_numpy(dtype=float)
        y_te = test["is_big_rally"].to_numpy(dtype=int)

        mu = X_tr.mean(axis=0)
        sd = X_tr.std(axis=0, ddof=1)
        sd = np.where(sd > 1e-12, sd, 1.0)
        X_tr_s = np.clip((X_tr - mu) / sd, -4.0, 4.0)
        X_te_s = np.clip((X_te - mu) / sd, -4.0, 4.0)

        beta = _fit_l2_logit_irls(X_tr_s, y_tr, l2_lambda=25.0)
        base_prob = _predict_logit_proba(X_te_s, beta)
        base_auc = _roc_auc_exact(y_te, base_prob)

        year_records.append(
            {
                "test_year": int(test_year),
                "train_rows_purged": len(train),
                "test_rows": len(test),
                "test_rally_rate_%": round(float(y_te.mean()) * 100, 2),
                "oos_roc_auc": round(base_auc, 4),
            }
        )

        # 5-repeat permutation importance on OOS AUC
        for j, feat in enumerate(feats):
            drops = []
            X_perm = X_te_s.copy()
            orig_col = X_te_s[:, j].copy()
            for _ in range(5):
                X_perm[:, j] = rng.permutation(orig_col)
                p_perm = _predict_logit_proba(X_perm, beta)
                drops.append(base_auc - _roc_auc_exact(y_te, p_perm))
            X_perm[:, j] = orig_col
            imp_records.append(
                {
                    "test_year": int(test_year),
                    "feature": feat,
                    "std_coef": float(beta[j + 1]),
                    "perm_auc_drop": float(np.mean(drops)),
                    "oos_roc_auc": base_auc,
                }
            )

    if not imp_records:
        return pd.DataFrame(), pd.DataFrame()

    res = pd.DataFrame(imp_records)
    agg = (
        res.groupby("feature", as_index=False)
        .agg(
            avg_std_coef=("std_coef", lambda s: round(float(s.mean()), 4)),
            avg_perm_auc_drop=("perm_auc_drop", lambda s: round(float(s.mean()), 5)),
            avg_oos_auc=("oos_roc_auc", lambda s: round(float(s.mean()), 4)),
            test_years=("test_year", "nunique"),
        )
        .sort_values("avg_perm_auc_drop", ascending=False)
    )
    return agg, pd.DataFrame(year_records)


def compute_pre_rally_event_study(
    df: pd.DataFrame, lookback: int = 20, cooldown: int = 20
) -> pd.DataFrame:
    """
    Module E1: Reverse chronological event study from t-20 to t-1 on full panel
    (pre-liquidity filter) with true 20-market-day cooldown per symbol.
    """
    work = df.sort_values(["symbol", "date"], kind="mergesort").reset_index(drop=True).copy()
    metrics = [
        "clean_accum_5d",
        "accum_persistence_10d",
        "asymmetry_5d",
        "top1_whale_5d",
        "rvol_20d",
        "vcp_vol_tightness",
        "rs_20d",
        "sector_ret_20d",
        "ret_5d",
    ]
    pct_cols = [f"{m}_pct" for m in metrics]
    for m, pcol in zip(metrics, pct_cols):
        work[pcol] = work.groupby("date")[m].rank(pct=True) * 100.0

    trig_mask = (work["is_big_rally"] == 1) & work["is_eligible"].fillna(False)
    cand = work.loc[trig_mask, ["symbol", "mkt_day_idx"]].copy()
    accepted_indices = []
    for _, grp in cand.groupby("symbol", sort=False):
        last_idx: Optional[int] = None
        for row_idx, m_idx in zip(grp.index, grp["mkt_day_idx"].to_numpy(dtype=np.int64)):
            if last_idx is None or (int(m_idx) - last_idx) >= cooldown:
                accepted_indices.append(row_idx)
                last_idx = int(m_idx)

    triggers = work.loc[accepted_indices, ["symbol", "mkt_day_idx"]].copy()
    n_events = len(triggers)
    if n_events == 0:
        return pd.DataFrame()

    history = (
        work[["symbol", "mkt_day_idx"] + pct_cols]
        .rename(columns={"mkt_day_idx": "hist_mkt_idx"})
        .sort_values("hist_mkt_idx", kind="mergesort")
    )

    rows = []
    for lag in range(lookback, 0, -1):
        target_df = pd.DataFrame(
            {
                "symbol": triggers["symbol"].values,
                "target_mkt_idx": triggers["mkt_day_idx"].to_numpy(dtype=np.int64) - lag,
            }
        ).sort_values("target_mkt_idx", kind="mergesort")

        matched = pd.merge_asof(
            target_df,
            history,
            left_on="target_mkt_idx",
            right_on="hist_mkt_idx",
            by="symbol",
            direction="backward",
            tolerance=2,
        )
        rows.append(
            {
                "days_before_rally": -lag,
                "rally_events": n_events,
                "matched_events": int(matched["hist_mkt_idx"].notna().sum()),
                **{
                    f"{m}_pct": round(float(matched[f"{m}_pct"].mean()), 2)
                    if matched[f"{m}_pct"].notna().any()
                    else np.nan
                    for m in metrics
                },
            }
        )
    return pd.DataFrame(rows)


def compute_regime_and_yearly_stability(
    df: pd.DataFrame, top_features: List[str], horizon: int = 20
) -> pd.DataFrame:
    """Module E2: Bull vs Bear/Sideways and Year-by-Year (2022–2026) stability."""
    elig = df[df["is_eligible"]].copy()
    elig["year"] = elig["date"].dt.year
    target = f"fwd_excess_{horizon}d"

    slices: List[Tuple[str, pd.DataFrame]] = [
        ("REGIME_BULL", elig[elig["is_bull_regime"] == True]),
        ("REGIME_BEAR_OR_SIDEWAYS", elig[elig["is_bull_regime"] == False]),
    ]
    for yr in sorted(elig["year"].unique()):
        slices.append((f"YEAR_{yr}", elig[elig["year"] == yr]))

    rows = []
    for slice_name, s_df in slices:
        for feat in top_features:
            sub = s_df[["date", feat, target]].dropna()
            if sub.empty:
                continue
            ics = _daily_spearman_ics(sub, feat, target)
            if len(ics) < 15:
                continue
            ic_arr = ics.to_numpy(dtype=float)
            rows.append(
                {
                    "slice": slice_name,
                    "feature": feat,
                    "mean_daily_ic": round(float(ic_arr.mean()), 4),
                    "ic_tstat_nw": round(newey_west_tstat(ic_arr, max_lag=horizon - 1), 2),
                    "valid_days": len(ic_arr),
                }
            )
    return pd.DataFrame(rows)


def compute_official_ohlcv_parity(
    df_5yr: pd.DataFrame,
    db_path: Path,
    top_features: List[str],
    horizon: int = 20,
    roundtrip_cost: float = 0.008,
) -> pd.DataFrame:
    """
    Module E3: 1-year official OHLCV parity check (2025-11-10 to 2026-12-08).
    Computes forward returns using official SQLite close_price & exact upper-circuit
    lock detection, merged with broker_alltime microstructure features.
    """
    conn = sqlite3.connect(str(db_path))
    try:
        ohlcv = pd.read_sql_query(
            """
            SELECT trade_date AS date, UPPER(TRIM(symbol)) AS symbol,
                   open_price, high_price, low_price, close_price, total_volume, total_turnover
            FROM daily_stock_summary
            WHERE COALESCE(is_quarantined, 0) = 0 AND close_price > 0
            """,
            conn,
        )
    finally:
        conn.close()

    ohlcv["date"] = pd.to_datetime(ohlcv["date"], errors="coerce").dt.normalize()
    ohlcv = ohlcv.dropna(subset=["date", "close_price"]).sort_values(
        ["symbol", "date"], kind="mergesort"
    )
    ohlcv = ohlcv.drop_duplicates(subset=["symbol", "date"], keep="last").reset_index(drop=True)

    market_dates = np.sort(ohlcv["date"].unique())
    date_to_idx = pd.Series(np.arange(len(market_dates), dtype=np.int64), index=market_dates)
    ohlcv["mkt_day_idx_off"] = ohlcv["date"].map(date_to_idx).astype(np.int64)
    ohlcv["ret_1d_off"] = ohlcv.groupby("symbol")["close_price"].pct_change()
    ohlcv["is_gap_off"] = ohlcv["ret_1d_off"].abs().fillna(0.0) > 0.125
    ohlcv["is_lock_off"] = (ohlcv["ret_1d_off"] >= 0.095) & (
        ohlcv["close_price"] >= ohlcv["high_price"] * 0.999
    )

    mkt_ret_off = (
        ohlcv.loc[~ohlcv["is_gap_off"]]
        .groupby("date")["ret_1d_off"]
        .median()
        .reindex(market_dates)
        .fillna(0.0)
    )
    mkt_idx_off = (1.0 + mkt_ret_off).cumprod()
    ohlcv = ohlcv.merge(
        pd.DataFrame({"date": market_dates, "mkt_idx_off": mkt_idx_off.values}),
        on="date",
        how="left",
    )
    mkt_idx_by_day = pd.Series(
        mkt_idx_off.values, index=np.arange(len(market_dates), dtype=np.int64)
    )

    ohlcv["gap_cumsum"] = ohlcv.groupby("symbol")["is_gap_off"].cumsum().astype(np.int64)
    ohlcv["_orig_idx"] = np.arange(len(ohlcv), dtype=np.int64)

    right_sorted = (
        ohlcv[["symbol", "mkt_day_idx_off", "close_price", "gap_cumsum"]]
        .rename(
            columns={
                "mkt_day_idx_off": "exit_mkt_idx",
                "close_price": "exit_close",
                "gap_cumsum": "exit_gap_cumsum",
            }
        )
        .sort_values("exit_mkt_idx", kind="mergesort")
    )
    left_h = pd.DataFrame(
        {
            "_orig_idx": ohlcv["_orig_idx"].values,
            "symbol": ohlcv["symbol"].values,
            "target_mkt_idx": (ohlcv["mkt_day_idx_off"] + horizon).astype(np.int64),
        }
    ).sort_values("target_mkt_idx", kind="mergesort")

    merged = pd.merge_asof(
        left_h,
        right_sorted,
        left_on="target_mkt_idx",
        right_on="exit_mkt_idx",
        by="symbol",
        direction="forward",
        tolerance=3,
    ).sort_values("_orig_idx", kind="mergesort")

    exit_close = merged["exit_close"].to_numpy(dtype=float)
    exit_mkt_idx = merged["exit_mkt_idx"].to_numpy(dtype=float)
    exit_gap_cumsum = merged["exit_gap_cumsum"].to_numpy(dtype=float)
    valid_exit = np.isfinite(exit_close) & np.isfinite(exit_mkt_idx)
    gap_in_win = np.where(valid_exit, (exit_gap_cumsum - ohlcv["gap_cumsum"].to_numpy()) > 0, True)
    valid_label = valid_exit & (~gap_in_win)

    exit_mkt_val = pd.Series(exit_mkt_idx).map(mkt_idx_by_day).to_numpy(dtype=float)
    raw_ret = exit_close / ohlcv["close_price"].to_numpy(dtype=float) - 1.0 - roundtrip_cost
    mkt_fwd = exit_mkt_val / ohlcv["mkt_idx_off"].to_numpy(dtype=float) - 1.0
    ohlcv["fwd_excess_official"] = np.where(valid_label, raw_ret - mkt_fwd, np.nan)

    # Merge with 5-year features on (date, symbol)
    feat_cols = list(dict.fromkeys(top_features))
    min_dt, max_dt = ohlcv["date"].min(), ohlcv["date"].max()
    sub_5yr = df_5yr.loc[
        (df_5yr["date"] >= min_dt) & (df_5yr["date"] <= max_dt) & df_5yr["is_eligible"],
        ["date", "symbol", f"fwd_excess_{horizon}d"] + feat_cols,
    ]
    joined = sub_5yr.merge(
        ohlcv[["date", "symbol", "is_lock_off", "fwd_excess_official"]],
        on=["date", "symbol"],
        how="inner",
    )
    joined = joined[~joined["is_lock_off"].fillna(False)]

    rows = []
    for feat in feat_cols:
        for label, tgt in [
            ("1YR_OFFICIAL_CLOSE", "fwd_excess_official"),
            ("1YR_VWAP_PROXY", f"fwd_excess_{horizon}d"),
        ]:
            sub = joined[["date", feat, tgt]].dropna()
            ics = _daily_spearman_ics(sub, feat, tgt)
            if len(ics) < 15:
                continue
            ic_arr = ics.to_numpy(dtype=float)
            rows.append(
                {
                    "slice": label,
                    "feature": feat,
                    "mean_daily_ic": round(float(ic_arr.mean()), 4),
                    "ic_tstat_nw": round(newey_west_tstat(ic_arr, max_lag=horizon - 1), 2),
                    "valid_days": len(ic_arr),
                }
            )
    return pd.DataFrame(rows)


# ---------------------------------------------------------------------------
# 4. Main Orchestrator
# ---------------------------------------------------------------------------

def main() -> None:
    t0 = time.time()
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    print("Step 1/6: Loading scrip fundamentals & 5-year broker_alltime equities...")
    fund_df = load_fundamentals(DB_PATH)
    panel, meta = load_5yr_floorsheet_panel(ALLTIME_DIR, fund_df)
    print(
        f"  Files={meta['total_files']} | Equities={meta['kept_equities']} | "
        f"Excluded non-equities={meta['excluded_non_equities']} (sample: {meta['sample_excluded'][:8]})"
    )
    print(
        f"  Loaded {len(panel):,} equity-days from {panel['date'].min().date()} to {panel['date'].max().date()}."
    )

    print("\nStep 2/6: Engineering 5-pillar features & market-calendar forward labels...")
    df, diag = build_features_and_labels(panel)
    elig = df[df["is_eligible"]]
    print(f"  Diagnostics: {diag}")
    print(f"  Full panel: {len(df):,} rows | Eligible (liquid & non-circuit): {len(elig):,} rows.")

    print("\nStep 3/6: Running Module A (Single-Factor IC across 5d/10d/20d/40d)...")
    ic_df = compute_ic_table(df, horizons=(5, 10, 20, 40))
    ic_df.to_csv(OUT_DIR / "factor_ic_by_horizon.csv", index=False)
    ic_20 = ic_df[ic_df["horizon"] == 20]
    print("\n--- 20-Day Horizon Single-Factor Predictors (Sorted by Mean IC) ---")
    print(ic_20.to_string(index=False))

    print("\nStep 4/6: Running Module B (Simultaneous Multivariate Fama-MacBeth)...")
    fm_df = compute_fama_macbeth(df, horizon=20)
    fm_df.to_csv(OUT_DIR / "fama_macbeth_multivariate.csv", index=False)
    print("\n--- Multivariate Fama-MacBeth (Independent Causal Slopes, 20d) ---")
    print(fm_df.to_string(index=False))

    print("\nStep 5/6: Running Module C (Pillar Regimes & Broker Ablation) & Module D (Purged Walk-Forward OOS)...")
    regimes_df = compute_pillar_regimes_and_ablation(df, horizon=20)
    regimes_df.to_csv(OUT_DIR / "pillar_alignment_regimes.csv", index=False)
    print("\n--- Pillar Alignment, Archetypes & Broker Ablation (20d Net) ---")
    print(regimes_df.to_string(index=False))

    wf_agg, wf_years = compute_walkforward_purged_oos(df, horizon=20)
    wf_agg.to_csv(OUT_DIR / "walkforward_oos_attribution.csv", index=False)
    wf_years.to_csv(OUT_DIR / "walkforward_oos_years.csv", index=False)
    print("\n--- Purged Expanding-Window Walk-Forward OOS Years (2024–2026) ---")
    print(wf_years.to_string(index=False))
    print("\n--- Walk-Forward OOS Feature Permutation Attribution ---")
    print(wf_agg.to_string(index=False))

    print("\nStep 6/6: Running Module E (Pre-Rally Event Study, Regime/Yearly Stability, & 1-Yr Official OHLCV Parity)...")
    ev_df = compute_pre_rally_event_study(df, lookback=20, cooldown=20)
    ev_df.to_csv(OUT_DIR / "event_study_t20_to_t1.csv", index=False)
    print("\n--- Pre-Rally Event Study (Percentile Rank t-20 to t-1) ---")
    print(ev_df.to_string(index=False))

    top_feats = ic_20.head(6)["feature"].tolist() + ic_20.tail(4)["feature"].tolist()
    top_feats = list(dict.fromkeys(top_feats))
    stab_df = compute_regime_and_yearly_stability(df, top_features=top_feats, horizon=20)
    parity_df = compute_official_ohlcv_parity(df, DB_PATH, top_features=top_feats, horizon=20)
    combined_stab = pd.concat([stab_df, parity_df], ignore_index=True)
    combined_stab.to_csv(OUT_DIR / "regime_and_yearly_stability.csv", index=False)
    print("\n--- 1-Year Official Close vs VWAP Parity Check ---")
    print(parity_df.to_string(index=False))

    print(f"\nCompleted in {time.time() - t0:.1f}s. CSVs saved to: {OUT_DIR}")


if __name__ == "__main__":
    main()
