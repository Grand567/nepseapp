#!/usr/bin/env python3
"""
NEPSE Solved Alpha & Macro-Regime Gated Portfolio Engine (2022–2026)
====================================================================

Solves the two core mathematical weaknesses identified in the 5-year NEPSE causality study:
  1. Target non-stationarity & feature/AUC decay in 2025–2026:
     - Replaces the non-stationary raw +15% rally target (14.6% base rate in 2024 vs
       1.6% in 2026) with stationary daily cross-sectional alpha targets (`y_rank_excess`
       and `y_top20_alpha`).
     - Replaces global Z-scoring with per-date cross-sectional rank normalization [-1, +1].
     - Separates true multi-broker consensus (`broad_accum_2to5_10d`, `clean_accum_10d`)
       from single-broker cornering (`top1_whale_5d`) and intra-broker churn
       (`broker_overlap_5d`), and adds Amihud illiquidity elasticity (`amihud_20d`),
       longer-horizon supply clearance (`dist_from_120d_high`), and peer sector breadth.
  2. Bear-market absolute return drag:
     - Adds strictly backward-looking macro NEPSE trend + breadth + turnover-momentum
       regime gating (`regime_exposure` in {1.0, 0.5, 0.0}) tested in a realistic
       20-tranche-averaged walk-forward portfolio simulator (2023–2026) net of 0.8%
       round-trip turnover fees.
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
OUT_DIR = ROOT_DIR / "backtest" / "results_solved_alpha"
REPORT_PATH = ROOT_DIR / "backtest" / "SOLVED_ALPHA_MODEL_REPORT.md"

EXCLUDED_SECTORS = {"Corporate Debenture", "Mutual Fund", "Promotor Share"}
NON_EQUITY_PATTERN = re.compile(r"(?:BD|D|B)\d{2,4}$|PO$|\d{2,4}$")


# ---------------------------------------------------------------------------
# 1. Data Loader with Broad-Broker Consensus Primitives
# ---------------------------------------------------------------------------

def load_fundamentals(db_path: Path) -> pd.DataFrame:
    """Load latest sector metadata per symbol from SQLite."""
    conn = sqlite3.connect(str(db_path))
    try:
        df = pd.read_sql_query(
            """
            SELECT UPPER(TRIM(symbol)) AS symbol,
                   TRIM(sector) AS sector,
                   updated_at
            FROM scrip_fundamentals
            """,
            conn,
        )
    finally:
        conn.close()

    if df.empty:
        return df
    df["sector"] = df["sector"].replace({"Hydropower": "Hydro Power"})
    df = df.sort_values(["symbol", "updated_at"]).drop_duplicates(
        subset=["symbol"], keep="last"
    )
    return df[["symbol", "sector"]].reset_index(drop=True)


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
    """Stream all common-equity JSON files in broker_alltime and extract daily metrics."""
    sector_map = dict(zip(fund_df["symbol"], fund_df["sector"]))
    json_files = sorted(
        f for f in glob.glob(str(alltime_dir / "*.json")) if not f.endswith(".gz")
    )
    if not json_files:
        raise FileNotFoundError(f"No JSON files found in {alltime_dir}")

    records: List[tuple] = []
    kept = 0
    excluded = 0

    for fpath in json_files:
        sym = os.path.basename(fpath)[:-5].strip().upper()
        sector = sector_map.get(sym, "Unknown")
        if not is_common_equity(sym, sector):
            excluded += 1
            continue
        kept += 1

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
            pos_nets: List[Tuple[float, float, float]] = []
            neg_nets: List[float] = []

            for arr in bmap.values():
                bq = float(arr[0] or 0.0)
                sq = float(arr[1] or 0.0)
                ba = float(arr[2] or 0.0)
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
                if nq > 0.0:
                    pos_nets.append((nq, bq, ba))
                elif nq < 0.0:
                    neg_nets.append(-nq)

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
            neg_nets.sort(reverse=True)

            top1_net_accum = (pos_nets[0][0] / total_buy_qty) if pos_nets else 0.0
            top5_net_buy_qty = sum(x[0] for x in pos_nets[:5])
            top2_to_5_net_buy_qty = sum(x[0] for x in pos_nets[1:5])
            top5_net_sell_qty = sum(neg_nets[:5])

            top5_net_accum_ratio = (top5_net_buy_qty - top5_net_sell_qty) / total_buy_qty
            broad_accum_2to5_ratio = (
                top2_to_5_net_buy_qty - top5_net_sell_qty
            ) / total_buy_qty

            top5_buy_q_sum = sum(x[1] for x in pos_nets[:5] if x[1] > 0.0)
            top5_buy_a_sum = sum(x[2] for x in pos_nets[:5] if x[1] > 0.0)
            if top5_buy_q_sum > 0.0 and vwap > 0.0:
                top5_buyer_vwap_prem = (top5_buy_a_sum / top5_buy_q_sum) / vwap - 1.0
            else:
                top5_buyer_vwap_prem = 0.0

            records.append(
                (
                    dt_str,
                    sym,
                    sector,
                    vwap,
                    total_buy_qty,
                    total_buy_amt,
                    total_trades,
                    avg_trade_qty,
                    broker_asymmetry,
                    broker_overlap_ratio,
                    top3_buy_conc,
                    top1_net_accum,
                    top5_net_accum_ratio,
                    broad_accum_2to5_ratio,
                    top5_buyer_vwap_prem,
                )
            )

    cols = [
        "date",
        "symbol",
        "sector",
        "price",
        "volume",
        "turnover",
        "trades",
        "avg_trade_qty",
        "broker_asymmetry",
        "broker_overlap_ratio",
        "top3_buy_conc",
        "top1_net_accum_ratio",
        "top5_net_accum_ratio",
        "broad_accum_2to5_ratio",
        "top5_buyer_vwap_prem",
    ]
    panel = pd.DataFrame.from_records(records, columns=cols)
    panel["date"] = pd.to_datetime(panel["date"], errors="coerce").dt.normalize()
    panel = panel.dropna(subset=["date", "price", "volume"])
    panel = panel.sort_values(["symbol", "date"], kind="mergesort").reset_index(drop=True)
    return panel, {"total_files": len(json_files), "kept": kept, "excluded": excluded}


# ---------------------------------------------------------------------------
# 2. Solved Features, Stationary Targets, & Backward-Looking Macro Regime
# ---------------------------------------------------------------------------

OLD_NAIVE_FEATURES: List[str] = [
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

SOLVED_FEATURES: List[str] = [
    "rs_dist_60d_high",
    "dist_from_60d_high",
    "dist_from_120d_high",
    "close_vs_ma50",
    "clean_accum_10d",
    "broad_accum_2to5_10d",
    "ticket_size_5d_z",
    "sector_ret_10d",
    "sector_breadth_ma20",
    "up_down_vol_20d",
    "amihud_20d",
    "log_turnover_20d",
    "broker_overlap_5d",
    "top1_whale_5d",
    "buyer_vwap_prem_5d",
]

NEW_FEATURES_AUDIT_LIST: List[str] = [
    "rs_dist_60d_high",
    "dist_from_60d_high",
    "dist_from_120d_high",
    "close_vs_ma50",
    "vcp_vol_tightness",
    "clean_accum_10d",
    "clean_accum_20d",
    "broad_accum_2to5_10d",
    "ticket_size_5d_z",
    "up_down_vol_20d",
    "amihud_20d",
    "log_turnover_20d",
    "broker_overlap_5d",
    "top1_whale_5d",
    "buyer_vwap_prem_5d",
    "sector_ret_10d",
    "sector_ret_20d",
    "sector_breadth_ma20",
]


def build_solved_panel(
    panel: pd.DataFrame,
    horizon: int = 20,
    rally_threshold: float = 0.15,
    min_turnover_20d: float = 2_000_000.0,
    roundtrip_cost: float = 0.008,
    max_exit_stale_days: int = 3,
) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """Build strictly backward-looking stock features, macro breadth regime, and stationary targets."""
    df = panel.sort_values(["symbol", "date"], kind="mergesort").reset_index(drop=True).copy()

    market_dates = np.sort(df["date"].dropna().unique())
    date_to_idx = pd.Series(
        np.arange(len(market_dates), dtype=np.int64), index=market_dates
    )
    df["mkt_day_idx"] = df["date"].map(date_to_idx).astype(np.int64)

    df["ret_1d"] = df.groupby("symbol", sort=False)["price"].pct_change()
    post_abs = df.loc[df["date"] >= pd.Timestamp("2026-04-01"), "ret_1d"].abs().dropna()
    p999_post = float(post_abs.quantile(0.999)) if len(post_abs) else np.nan
    post_thresh = 0.165 if (np.isfinite(p999_post) and p999_post > 0.125) else 0.125
    gap_thresh = np.where(df["date"] >= pd.Timestamp("2026-04-01"), post_thresh, 0.125)
    df["is_corp_action_gap"] = df["ret_1d"].abs().fillna(0.0) > gap_thresh

    circuit_thresh = np.where(
        (df["date"] >= pd.Timestamp("2026-04-01")) & (post_thresh > 0.125),
        0.140,
        0.092,
    )
    df["is_upper_circuit_proxy"] = df["ret_1d"].fillna(0.0) >= circuit_thresh

    # Market index
    mkt_ret = (
        df.loc[~df["is_corp_action_gap"]]
        .groupby("date")["ret_1d"]
        .median()
        .reindex(market_dates)
        .fillna(0.0)
    )
    mkt_idx = (1.0 + mkt_ret).cumprod()
    df = df.merge(
        pd.DataFrame({"date": market_dates, "mkt_idx": mkt_idx.values}),
        on="date",
        how="left",
    )
    mkt_idx_by_day = pd.Series(
        mkt_idx.values, index=np.arange(len(market_dates), dtype=np.int64)
    )

    g = df.groupby("symbol", group_keys=False)

    # ---- Overhead Supply & Structure ----
    df["high_60d"] = g["price"].transform(lambda s: s.rolling(60, min_periods=20).max())
    df["high_120d"] = g["price"].transform(lambda s: s.rolling(120, min_periods=40).max())
    df["dist_from_60d_high"] = df["price"] / df["high_60d"] - 1.0
    df["dist_from_120d_high"] = df["price"] / df["high_120d"] - 1.0
    df["ma20"] = g["price"].transform(lambda s: s.rolling(20, min_periods=10).mean())
    df["ma50"] = g["price"].transform(lambda s: s.rolling(50, min_periods=25).mean())
    df["close_vs_ma50"] = df["price"] / df["ma50"] - 1.0
    df["ret_5d"] = g["price"].pct_change(5)
    gap_5 = g["is_corp_action_gap"].transform(lambda s: s.rolling(5, min_periods=1).max()).fillna(0).astype(bool)
    df.loc[gap_5, "ret_5d"] = np.nan

    clean_ret_1d = df["ret_1d"].where(~df["is_corp_action_gap"])
    df["_clean_ret_1d"] = clean_ret_1d
    cg = df.groupby("symbol", group_keys=False)["_clean_ret_1d"]
    std_10 = cg.transform(lambda s: s.rolling(10, min_periods=5).std())
    std_40 = cg.transform(lambda s: s.rolling(40, min_periods=20).std())
    df["vcp_vol_tightness"] = -(std_10 / std_40.replace(0, np.nan))

    # ---- Volume, Supply Elasticity, & Amihud ----
    med_vol_20 = g["volume"].transform(lambda s: s.rolling(20, min_periods=10).median())
    df["rvol_20d"] = np.log1p((df["volume"] / med_vol_20.replace(0, np.nan)).clip(0, 50))
    df["turnover_20d_avg"] = g["turnover"].transform(lambda s: s.rolling(20, min_periods=10).mean())
    df["log_turnover_20d"] = np.log1p(df["turnover_20d_avg"].clip(lower=0.0))

    daily_amihud = clean_ret_1d.abs() / (df["turnover"] / 1_000_000.0).replace(0, np.nan)
    df["_amihud_1d"] = daily_amihud.clip(0, 5.0)
    amihud_20_raw = df.groupby("symbol", group_keys=False)["_amihud_1d"].transform(
        lambda s: s.rolling(20, min_periods=10).mean()
    )
    df["amihud_20d"] = np.log1p(amihud_20_raw)

    df["_up_vol"] = np.where(clean_ret_1d > 0.0, df["volume"], 0.0)
    df["_dn_vol"] = np.where(clean_ret_1d < 0.0, df["volume"], 0.0)
    up_20 = df.groupby("symbol", group_keys=False)["_up_vol"].transform(
        lambda s: s.rolling(20, min_periods=10).sum()
    )
    dn_20 = df.groupby("symbol", group_keys=False)["_dn_vol"].transform(
        lambda s: s.rolling(20, min_periods=10).sum()
    )
    df["up_down_vol_20d"] = np.log((up_20 + 1.0) / (dn_20 + 1.0))

    # ---- Clean Multi-Broker Demand & Trap Penalties ----
    df["accum_10d"] = g["top5_net_accum_ratio"].transform(lambda s: s.rolling(10, min_periods=5).mean())
    df["accum_20d"] = g["top5_net_accum_ratio"].transform(lambda s: s.rolling(20, min_periods=10).mean())
    clean_mult = 1.0 - df["broker_overlap_ratio"].clip(0, 1)
    df["clean_accum_10d"] = df["accum_10d"] * clean_mult
    df["clean_accum_20d"] = df["accum_20d"] * clean_mult

    df["_broad_clean_1d"] = df["broad_accum_2to5_ratio"] * clean_mult
    df["broad_accum_2to5_10d"] = df.groupby("symbol", group_keys=False)["_broad_clean_1d"].transform(
        lambda s: s.rolling(10, min_periods=5).mean()
    )

    df["_pos_accum_day"] = (df["top5_net_accum_ratio"] > 0.0).astype(float)
    df["accum_persistence_10d"] = df.groupby("symbol", group_keys=False)["_pos_accum_day"].transform(
        lambda s: s.rolling(10, min_periods=5).mean()
    )
    df["top1_whale_5d"] = g["top1_net_accum_ratio"].transform(lambda s: s.rolling(5, min_periods=3).mean())
    df["asymmetry_5d"] = g["broker_asymmetry"].transform(lambda s: s.rolling(5, min_periods=3).mean())
    df["broker_overlap_5d"] = g["broker_overlap_ratio"].transform(lambda s: s.rolling(5, min_periods=3).mean())

    qty_mean_30 = g["avg_trade_qty"].transform(lambda s: s.rolling(30, min_periods=15).mean())
    qty_std_30 = g["avg_trade_qty"].transform(lambda s: s.rolling(30, min_periods=15).std())
    df["ticket_size_z"] = (
        (df["avg_trade_qty"] - qty_mean_30) / qty_std_30.replace(0, np.nan)
    ).clip(-5, 5)
    df["ticket_size_5d_z"] = g["ticket_size_z"].transform(lambda s: s.rolling(5, min_periods=3).mean())

    df["buyer_vwap_prem_5d"] = (
        g["top5_buyer_vwap_prem"].transform(lambda s: s.rolling(5, min_periods=3).mean())
    ).clip(-0.05, 0.05)

    # ---- Relative Strength ----
    df["rs_ratio"] = df["price"] / df["mkt_idx"]
    df["rs_20d"] = g["rs_ratio"].pct_change(20)
    gap_20 = g["is_corp_action_gap"].transform(lambda s: s.rolling(20, min_periods=1).max()).fillna(0).astype(bool)
    df.loc[gap_20, "rs_20d"] = np.nan
    rs_high_60 = g["rs_ratio"].transform(lambda s: s.rolling(60, min_periods=20).max())
    df["rs_dist_60d_high"] = df["rs_ratio"] / rs_high_60 - 1.0

    # ---- Sector Rotation & Leave-One-Out Peer Breadth ----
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
    df["sector_ret_10d"] = np.expm1(sg.transform(lambda s: s.rolling(10, min_periods=5).sum()))
    df["sector_ret_20d"] = np.expm1(sg.transform(lambda s: s.rolling(20, min_periods=10).sum()))

    df["_above_ma20_num"] = np.where(df["ma20"].notna(), (df["price"] > df["ma20"]).astype(float), np.nan)
    valid_sb = df["sector"].notna() & (df["sector"] != "Unknown") & df["_above_ma20_num"].notna()
    sb_stats = (
        df.loc[valid_sb]
        .groupby(["date", "sector"])["_above_ma20_num"]
        .agg(_sb_sum="sum", _sb_cnt="count")
        .reset_index()
    )
    df = df.merge(sb_stats, on=["date", "sector"], how="left")
    own_sb = valid_sb & (df["_sb_cnt"] >= 5)
    other_sb = (~valid_sb) & (df["sector"] != "Unknown") & (df["_sb_cnt"] >= 4)
    sec_breadth = np.full(len(df), np.nan, dtype=float)
    sec_breadth[own_sb.to_numpy()] = (
        df.loc[own_sb, "_sb_sum"].to_numpy() - df.loc[own_sb, "_above_ma20_num"].to_numpy()
    ) / (df.loc[own_sb, "_sb_cnt"].to_numpy() - 1.0)
    sec_breadth[other_sb.to_numpy()] = (
        df.loc[other_sb, "_sb_sum"].to_numpy() / df.loc[other_sb, "_sb_cnt"].to_numpy()
    )
    df["sector_breadth_ma20"] = sec_breadth

    df = df.drop(
        columns=[
            "_clean_ret_1d",
            "_amihud_1d",
            "_up_vol",
            "_dn_vol",
            "_broad_clean_1d",
            "_pos_accum_day",
            "_sec_sum",
            "_sec_cnt",
            "_log_loo_sec",
            "_above_ma20_num",
            "_sb_sum",
            "_sb_cnt",
        ]
    )

    # ---- Backward-Looking Macro Breadth & Exposure Schedule ----
    df["is_liquid"] = (df["turnover_20d_avg"] >= min_turnover_20d).fillna(False)
    df["is_eligible"] = df["is_liquid"] & (~df["is_upper_circuit_proxy"].fillna(False))

    liq_df = df.loc[df["is_liquid"]].copy()
    liq_df["_abv20"] = (liq_df["price"] > liq_df["ma20"]).astype(float)
    liq_df["_abv50"] = (liq_df["price"] > liq_df["ma50"]).astype(float)
    liq_df["_near60"] = (liq_df["dist_from_60d_high"] >= -0.08).astype(float)

    macro = (
        liq_df.groupby("date", sort=True)
        .agg(
            mkt_breadth_ma20=("_abv20", "mean"),
            mkt_breadth_ma50=("_abv50", "mean"),
            mkt_near_high_pct=("_near60", "mean"),
            total_liq_turnover=("turnover", "sum"),
        )
        .reindex(market_dates)
    )
    macro["mkt_idx"] = mkt_idx.values
    macro["mkt_ma20"] = macro["mkt_idx"].rolling(20, min_periods=10).mean()
    macro["mkt_ma50"] = macro["mkt_idx"].rolling(50, min_periods=25).mean()
    to_10 = macro["total_liq_turnover"].rolling(10, min_periods=5).mean()
    to_60 = macro["total_liq_turnover"].rolling(60, min_periods=20).mean()
    macro["mkt_turnover_ratio"] = to_10 / to_60.replace(0, np.nan)

    full_on = ((macro["mkt_idx"] > macro["mkt_ma50"]) & (macro["mkt_breadth_ma20"] >= 0.45)) | (
        (macro["mkt_breadth_ma20"] >= 0.55) & (macro["mkt_turnover_ratio"] >= 1.05)
    )
    half_on = (
        (macro["mkt_idx"] > macro["mkt_ma50"])
        | (macro["mkt_breadth_ma20"] >= 0.45)
        | (macro["mkt_turnover_ratio"] >= 1.15)
    )
    macro["regime_exposure"] = np.where(full_on, 1.0, np.where(half_on, 0.5, 0.0))
    macro = macro.reset_index().rename(columns={"index": "date"})

    df = df.merge(
        macro[
            [
                "date",
                "mkt_breadth_ma20",
                "mkt_breadth_ma50",
                "mkt_turnover_ratio",
                "regime_exposure",
            ]
        ],
        on="date",
        how="left",
    )

    # ---- Market-Calendar 20-Day Forward Labels ----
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
    left_h = pd.DataFrame(
        {
            "_orig_idx": df["_orig_idx"].values,
            "symbol": df["symbol"].values,
            "target_mkt_idx": (df["mkt_day_idx"] + horizon).astype(np.int64),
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

    exit_mkt_val = pd.Series(exit_mkt_idx).map(mkt_idx_by_day).to_numpy(dtype=float)
    gross_ret = exit_price / df["price"].to_numpy(dtype=float) - 1.0
    net_ret = gross_ret - roundtrip_cost
    mkt_fwd = exit_mkt_val / df["mkt_idx"].to_numpy(dtype=float) - 1.0

    df[f"fwd_ret_{horizon}d_gross"] = np.where(valid_label, gross_ret, np.nan)
    df[f"fwd_ret_{horizon}d"] = np.where(valid_label, net_ret, np.nan)
    df[f"fwd_excess_{horizon}d"] = np.where(valid_label, net_ret - mkt_fwd, np.nan)
    df[f"fwd_exit_mkt_idx_{horizon}d"] = np.where(valid_label, exit_mkt_idx, np.nan)
    df = df.drop(columns=["_orig_idx", "gap_cumsum"])

    df["is_big_rally"] = (df[f"fwd_ret_{horizon}d"] >= rally_threshold).astype(float)
    df.loc[df[f"fwd_ret_{horizon}d"].isna(), "is_big_rally"] = np.nan

    # ---- Stationary Cross-Sectional Targets (on Eligible Universe per Date) ----
    df["y_rank_excess"] = np.nan
    df["y_top20_alpha"] = np.nan
    elig_mask = df["is_eligible"] & df[f"fwd_excess_{horizon}d"].notna()
    pct_exc = df.loc[elig_mask].groupby("date")[f"fwd_excess_{horizon}d"].rank(pct=True)
    df.loc[elig_mask, "y_rank_excess"] = (2.0 * pct_exc - 1.0).to_numpy()
    df.loc[elig_mask, "y_top20_alpha"] = (pct_exc >= 0.80).astype(float).to_numpy()

    return df, macro


# ---------------------------------------------------------------------------
# 3. Statistical Helpers & Cross-Sectional Rank Normalization
# ---------------------------------------------------------------------------

def newey_west_tstat(values: np.ndarray, max_lag: int) -> float:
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


def audit_new_features_ic(df: pd.DataFrame, horizon: int = 20) -> pd.DataFrame:
    elig = df[df["is_eligible"]]
    target = f"fwd_excess_{horizon}d"
    rows = []
    for feat in NEW_FEATURES_AUDIT_LIST:
        sub = elig[["date", feat, target, "y_top20_alpha"]].dropna()
        ics = _daily_spearman_ics(sub, feat, target)
        if len(ics) < 30:
            continue
        cnt = sub.groupby("date", sort=False)[feat].transform("count")
        sub_q = sub.loc[cnt >= 15].copy()
        pct = sub_q.groupby("date", sort=False)[feat].rank(pct=True)
        q_top = sub_q.loc[pct > 0.80].groupby("date")[target].mean()
        q_bot = sub_q.loc[pct <= 0.20].groupby("date")[target].mean()
        spread = (q_top - q_bot).dropna()
        ic_arr = ics.to_numpy(dtype=float)
        rows.append(
            {
                "feature": feat,
                "mean_daily_ic": round(float(ic_arr.mean()), 4),
                "ic_tstat_nw": round(newey_west_tstat(ic_arr, max_lag=horizon - 1), 2),
                "q5_minus_q1_excess_%": round(float(spread.mean()) * 100, 2),
                "valid_days": len(ic_arr),
            }
        )
    return pd.DataFrame(rows).sort_values("mean_daily_ic", ascending=False)


def _fit_l2_logit_irls(
    X: np.ndarray, y: np.ndarray, l2_lambda: float = 25.0, max_iter: int = 30
) -> np.ndarray:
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
    return 1.0 / (1.0 + np.exp(-np.clip(Xd @ beta, -30.0, 30.0)))


def _fit_ridge(X: np.ndarray, y: np.ndarray, l2_lambda: float) -> np.ndarray:
    n, p = X.shape
    Xd = np.column_stack([np.ones(n), X])
    reg = np.diag(np.concatenate([[0.0], np.full(p, l2_lambda)]))
    return np.linalg.solve(Xd.T @ Xd + reg, Xd.T @ y)


def _predict_linear(X: np.ndarray, beta: np.ndarray) -> np.ndarray:
    return np.column_stack([np.ones(len(X)), X]) @ beta


def _roc_auc_exact(y_true: np.ndarray, y_score: np.ndarray) -> float:
    n_pos = int((y_true == 1).sum())
    n_neg = int((y_true == 0).sum())
    if n_pos == 0 or n_neg == 0:
        return np.nan
    ranks = pd.Series(y_score).rank(method="average").to_numpy(dtype=float)
    return float((ranks[y_true == 1].sum() - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg))


# ---------------------------------------------------------------------------
# 4. Walk-Forward OOS Models & Evaluation (2023–2026)
# ---------------------------------------------------------------------------

def generate_oos_predictions(
    df: pd.DataFrame, horizon: int = 20
) -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """
    Generate strictly purged out-of-sample predictions for 2023–2026 across:
      1. Old_Naive_RawRally_Logit
      2. Solved_Stationary_Logit
      3. Solved_Purged_Ridge
      4. Solved_ClosedForm_SupplyDemand
      5. Naive_5Pillar_Score (equal-weight rank composite from prior 5-pillar structure)
    """
    work = df[df["is_eligible"]].copy()
    work["year"] = work["date"].dt.year

    # Daily cross-sectional rank normalization [-1, +1] for solved features (zero lookahead!)
    rank_cols = []
    for f in SOLVED_FEATURES:
        rc = f"r_{f}"
        work[rc] = 2.0 * work.groupby("date", sort=False)[f].rank(pct=True) - 1.0
        work[rc] = work[rc].fillna(0.0)
        rank_cols.append(rc)

    # Zero-parameter Closed-Form Supply-Demand Equation
    work["score_Solved_ClosedForm_SupplyDemand"] = (
        0.28 * work["r_rs_dist_60d_high"]
        + 0.20 * work["r_dist_from_60d_high"]
        + 0.14 * work["r_clean_accum_10d"]
        + 0.10 * work["r_ticket_size_5d_z"]
        + 0.10 * work["r_sector_ret_10d"]
        - 0.14 * work["r_broker_overlap_5d"]
        - 0.12 * work["r_log_turnover_20d"]
        - 0.08 * work["r_top1_whale_5d"]
    )

    # Prior Naive 5-pillar composite score for portfolio comparison
    for nf in ["dist_from_60d_high", "vcp_vol_tightness", "rvol_20d", "clean_accum_10d", "rs_20d", "sector_ret_20d"]:
        work[f"_nr_{nf}"] = work.groupby("date", sort=False)[nf].rank(pct=True).fillna(0.5)
    work["score_Naive_5Pillar"] = (
        work["_nr_dist_from_60d_high"]
        + work["_nr_vcp_vol_tightness"]
        + work["_nr_rvol_20d"]
        + work["_nr_clean_accum_10d"]
        + work["_nr_rs_20d"]
        + work["_nr_sector_ret_20d"]
    ) / 6.0

    # Expanding-window purged predictions for years 2023, 2024, 2025, 2026
    exit_col = f"fwd_exit_mkt_idx_{horizon}d"
    work["score_Old_Naive_RawRally_Logit"] = np.nan
    work["score_Solved_Stationary_Logit"] = np.nan
    work["score_Solved_Purged_Ridge"] = np.nan

    ridge_weight_rows = []
    years = sorted(work["year"].unique())
    oos_years = [y for y in years if y >= 2023]

    for test_year in oos_years:
        test_mask = work["year"] == test_year
        if not test_mask.any():
            continue
        first_test_idx = work.loc[test_mask, "mkt_day_idx"].min()
        purged_train_mask = (work["year"] < test_year) & (work[exit_col] < first_test_idx)

        # 1. Old Naive RawRally Logit
        tr_old = work.loc[purged_train_mask, OLD_NAIVE_FEATURES + ["is_big_rally"]].dropna()
        te_old_idx = work.loc[test_mask, OLD_NAIVE_FEATURES].dropna().index
        if len(tr_old) >= 500 and tr_old["is_big_rally"].nunique() >= 2 and len(te_old_idx) > 0:
            X_tr = tr_old[OLD_NAIVE_FEATURES].to_numpy(dtype=float)
            y_tr = tr_old["is_big_rally"].to_numpy(dtype=int)
            mu = X_tr.mean(axis=0)
            sd = np.where(X_tr.std(axis=0, ddof=1) > 1e-12, X_tr.std(axis=0, ddof=1), 1.0)
            X_tr_s = np.clip((X_tr - mu) / sd, -4.0, 4.0)
            X_te_s = np.clip((work.loc[te_old_idx, OLD_NAIVE_FEATURES].to_numpy(dtype=float) - mu) / sd, -4.0, 4.0)
            beta_old = _fit_l2_logit_irls(X_tr_s, y_tr, l2_lambda=25.0)
            work.loc[te_old_idx, "score_Old_Naive_RawRally_Logit"] = _predict_logit_proba(X_te_s, beta_old)

        # 2. Solved Stationary Logit & 3. Solved Purged Ridge (on rank-normalized features)
        tr_sol = work.loc[
            purged_train_mask & work["y_rank_excess"].notna() & work["y_top20_alpha"].notna()
        ]
        if len(tr_sol) >= 500 and len(work.loc[test_mask]) > 0:
            X_tr_r = tr_sol[rank_cols].to_numpy(dtype=float)
            y_tr_bin = tr_sol["y_top20_alpha"].to_numpy(dtype=int)
            y_tr_rank = tr_sol["y_rank_excess"].to_numpy(dtype=float)
            X_te_r = work.loc[test_mask, rank_cols].to_numpy(dtype=float)

            beta_sol_logit = _fit_l2_logit_irls(
                X_tr_r, y_tr_bin, l2_lambda=0.05 * len(X_tr_r)
            )
            work.loc[test_mask, "score_Solved_Stationary_Logit"] = _predict_logit_proba(
                X_te_r, beta_sol_logit
            )

            # Strong shrinkage Ridge: lambda = 0.25 * n
            beta_ridge = _fit_ridge(X_tr_r, y_tr_rank, l2_lambda=0.25 * len(X_tr_r))
            work.loc[test_mask, "score_Solved_Purged_Ridge"] = _predict_linear(
                X_te_r, beta_ridge
            )

            row_w = {"test_year": int(test_year), "train_rows_purged": len(tr_sol)}
            for fname, w_val in zip(SOLVED_FEATURES, beta_ridge[1:]):
                row_w[fname] = round(float(w_val), 4)
            ridge_weight_rows.append(row_w)

    # Evaluate OOS metrics overall (2023–2026) and per year
    oos = work.loc[work["year"] >= 2023].copy()
    models = [
        ("Old_Naive_RawRally_Logit", "score_Old_Naive_RawRally_Logit"),
        ("Solved_Stationary_Logit", "score_Solved_Stationary_Logit"),
        ("Solved_Purged_Ridge", "score_Solved_Purged_Ridge"),
        ("Solved_ClosedForm_SupplyDemand", "score_Solved_ClosedForm_SupplyDemand"),
    ]
    eval_rows = []
    target = f"fwd_excess_{horizon}d"

    slices = [("OVERALL_2023_2026", oos)] + [
        (f"YEAR_{yr}", oos[oos["year"] == yr]) for yr in oos_years
    ]
    for slice_name, sdf in slices:
        for mname, scol in models:
            sub = sdf[["date", scol, target, "fwd_ret_20d", "y_top20_alpha"]].dropna()
            if sub.empty:
                continue
            ics = _daily_spearman_ics(sub, scol, target)
            if len(ics) < 20:
                continue
            ic_arr = ics.to_numpy(dtype=float)

            # Daily Top Decile (D10) vs Bottom Decile (D1)
            cnt = sub.groupby("date", sort=False)[scol].transform("count")
            sub_d = sub.loc[cnt >= 20].copy()
            pct = sub_d.groupby("date", sort=False)[scol].rank(pct=True)
            d10 = sub_d.loc[pct > 0.90].groupby("date").agg(
                exc=(target, "mean"), net=("fwd_ret_20d", "mean")
            )
            d1 = sub_d.loc[pct <= 0.10].groupby("date").agg(exc=(target, "mean"))
            dj = d10.join(d1, lsuffix="_10", rsuffix="_1", how="inner")

            auc = _roc_auc_exact(
                sub["y_top20_alpha"].to_numpy(dtype=int), sub[scol].to_numpy(dtype=float)
            )
            eval_rows.append(
                {
                    "slice": slice_name,
                    "model": mname,
                    "oos_mean_ic": round(float(ic_arr.mean()), 4),
                    "ic_tstat_nw": round(newey_west_tstat(ic_arr, max_lag=horizon - 1), 2),
                    "oos_top20_alpha_auc": round(auc, 4),
                    "d10_minus_d1_excess_%": round(
                        float((dj["exc_10"] - dj["exc_1"]).mean()) * 100, 2
                    )
                    if not dj.empty
                    else np.nan,
                    "d10_avg_excess_%": round(float(dj["exc_10"].mean()) * 100, 2)
                    if not dj.empty
                    else np.nan,
                    "d10_avg_net_ret_%": round(float(dj["net"].mean()) * 100, 2)
                    if not dj.empty
                    else np.nan,
                    "valid_days": len(ic_arr),
                }
            )

    return oos, pd.DataFrame(eval_rows), pd.DataFrame(ridge_weight_rows)


# ---------------------------------------------------------------------------
# 5. Realistic 20-Tranche-Averaged Walk-Forward Portfolio Simulator (2023–2026)
# ---------------------------------------------------------------------------

def simulate_20_tranche_portfolio(
    oos_df: pd.DataFrame,
    score_col: Optional[str],
    use_regime_gate: bool,
    top_n: int = 10,
    horizon: int = 20,
    roundtrip_cost: float = 0.008,
) -> Dict[str, object]:
    """
    Simulate 20-market-day non-overlapping rebalanced portfolios across all 20
    start-day offsets (0..19) so results have zero rebalance-date timing luck.
    """
    gross_col = f"fwd_ret_{horizon}d_gross"
    max_mkt_idx = int(oos_df["mkt_day_idx"].max())
    oos_dates = (
        oos_df[["mkt_day_idx", "date", "regime_exposure"]]
        .drop_duplicates("mkt_day_idx")
        .sort_values("mkt_day_idx")
    )
    # Only rebalance where full 20-day exit window fits inside sample
    valid_rebal_indices = oos_dates.loc[
        oos_dates["mkt_day_idx"] <= max_mkt_idx - horizon, "mkt_day_idx"
    ].to_numpy(dtype=np.int64)

    by_idx = {int(k): grp for k, grp in oos_df.groupby("mkt_day_idx", sort=False)}
    exp_map = dict(zip(oos_dates["mkt_day_idx"], oos_dates["regime_exposure"]))
    date_map = dict(zip(oos_dates["mkt_day_idx"], oos_dates["date"]))

    tranche_metrics = []
    yearly_bucket: Dict[int, List[float]] = {2023: [], 2024: [], 2025: [], 2026: []}
    missing_exit_count = 0
    total_pick_count = 0

    for offset in range(horizon):
        reb_list = valid_rebal_indices[offset::horizon]
        if len(reb_list) < 5:
            continue

        equity = 1.0
        peak = 1.0
        max_dd = 0.0
        prev_weights: Dict[str, float] = {}
        period_rets: List[float] = []
        exposures: List[float] = []
        turnovers: List[float] = []
        yr_eq: Dict[int, List[float]] = {2023: [], 2024: [], 2025: [], 2026: []}

        for m_idx in reb_list:
            m_int = int(m_idx)
            day_df = by_idx.get(m_int)
            if day_df is None or len(day_df) < 20:
                continue

            if score_col is None:
                cand = day_df
                picks = cand
            else:
                cand = day_df.dropna(subset=[score_col])
                if len(cand) < 20:
                    continue
                picks = cand.nlargest(top_n, score_col)

            exp = float(exp_map.get(m_int, 1.0)) if use_regime_gate else 1.0
            if exp <= 0.0 or len(picks) == 0:
                new_weights: Dict[str, float] = {}
                gross_port_ret = 0.0
            else:
                w_each = exp / len(picks)
                new_weights = dict(zip(picks["symbol"].tolist(), [w_each] * len(picks)))
                r_vals = picks[gross_col].to_numpy(dtype=float)
                total_pick_count += len(r_vals)
                missing_exit_count += int(np.isnan(r_vals).sum())
                # Conservative zero-lookahead treatment if a holding hits a corp-action gap
                r_clean = np.where(np.isfinite(r_vals), r_vals, 0.0)
                gross_port_ret = float(exp * r_clean.mean())

            all_syms = set(prev_weights.keys()) | set(new_weights.keys())
            abs_diff = sum(
                abs(new_weights.get(s, 0.0) - prev_weights.get(s, 0.0)) for s in all_syms
            )
            one_way_turnover = 0.5 * abs_diff
            fee = roundtrip_cost * one_way_turnover
            net_port_ret = gross_port_ret - fee

            equity *= 1.0 + net_port_ret
            if equity > peak:
                peak = equity
            dd = equity / peak - 1.0
            if dd < max_dd:
                max_dd = dd

            period_rets.append(net_port_ret)
            exposures.append(exp)
            turnovers.append(one_way_turnover)
            yr = pd.Timestamp(date_map[m_int]).year
            if yr in yr_eq:
                yr_eq[yr].append(net_port_ret)
            prev_weights = new_weights

        if not period_rets:
            continue

        pr = np.asarray(period_rets, dtype=float)
        periods_per_year = 240.0 / horizon  # ~240 NEPSE sessions/year = 12 periods/yr
        n_years = len(pr) / periods_per_year
        total_ret = equity - 1.0
        cagr = (equity ** (1.0 / n_years) - 1.0) if n_years > 0 and equity > 0 else np.nan
        ann_vol = float(pr.std(ddof=1) * np.sqrt(periods_per_year)) if len(pr) > 1 else 0.0
        ann_ret_arith = float(pr.mean() * periods_per_year)
        sharpe = (ann_ret_arith / ann_vol) if ann_vol > 0 else 0.0
        calmar = (cagr / abs(max_dd)) if max_dd < 0 else np.nan
        invested_rets = pr[np.asarray(exposures) > 0]
        win_rate = float((invested_rets > 0).mean()) * 100 if len(invested_rets) else np.nan

        tranche_metrics.append(
            {
                "total_ret": total_ret,
                "cagr": cagr,
                "ann_vol": ann_vol,
                "sharpe": sharpe,
                "max_dd": max_dd,
                "calmar": calmar,
                "win_rate": win_rate,
                "avg_exp": float(np.mean(exposures)) * 100,
                "avg_turnover": float(np.mean(turnovers)) * 100,
            }
        )
        for yr, rets_y in yr_eq.items():
            if rets_y:
                comp_y = float(np.prod(1.0 + np.asarray(rets_y)) - 1.0)
                yearly_bucket[yr].append(comp_y)

    tm = pd.DataFrame(tranche_metrics)
    return {
        "total_net_ret_%": round(float(tm["total_ret"].mean()) * 100, 2),
        "cagr_%": round(float(tm["cagr"].mean()) * 100, 2),
        "ann_vol_%": round(float(tm["ann_vol"].mean()) * 100, 2),
        "sharpe": round(float(tm["sharpe"].mean()), 2),
        "max_dd_%": round(float(tm["max_dd"].mean()) * 100, 2),
        "calmar": round(float(tm["calmar"].mean()), 2),
        "invested_win_rate_%": round(float(tm["win_rate"].mean()), 1),
        "avg_exposure_%": round(float(tm["avg_exp"].mean()), 1),
        "avg_oneway_turnover_%": round(float(tm["avg_turnover"].mean()), 1),
        "yr_2023_%": round(float(np.mean(yearly_bucket[2023])) * 100, 2),
        "yr_2024_%": round(float(np.mean(yearly_bucket[2024])) * 100, 2),
        "yr_2025_%": round(float(np.mean(yearly_bucket[2025])) * 100, 2),
        "yr_2026_%": round(float(np.mean(yearly_bucket[2026])) * 100, 2),
        "missing_exit_pct": round(
            (missing_exit_count / total_pick_count * 100) if total_pick_count else 0.0, 3
        ),
    }


# ---------------------------------------------------------------------------
# 6. 1-Year Official Close Parity Check (2025-11-10 to 2026-12-08)
# ---------------------------------------------------------------------------

def run_official_1yr_parity(
    oos_df: pd.DataFrame, db_path: Path, horizon: int = 20, roundtrip_cost: float = 0.008
) -> pd.DataFrame:
    conn = sqlite3.connect(str(db_path))
    try:
        ohlcv = pd.read_sql_query(
            """
            SELECT trade_date AS date, UPPER(TRIM(symbol)) AS symbol,
                   high_price, close_price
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
    gross_ret = exit_close / ohlcv["close_price"].to_numpy(dtype=float) - 1.0
    net_ret = gross_ret - roundtrip_cost
    mkt_fwd = exit_mkt_val / ohlcv["mkt_idx_off"].to_numpy(dtype=float) - 1.0
    ohlcv["fwd_ret_off_gross"] = np.where(valid_label, gross_ret, np.nan)
    ohlcv["fwd_ret_off"] = np.where(valid_label, net_ret, np.nan)
    ohlcv["fwd_excess_off"] = np.where(valid_label, net_ret - mkt_fwd, np.nan)

    score_cols = [
        "score_Old_Naive_RawRally_Logit",
        "score_Solved_Stationary_Logit",
        "score_Solved_Purged_Ridge",
        "score_Solved_ClosedForm_SupplyDemand",
    ]
    joined = oos_df[
        ["date", "symbol", "mkt_day_idx", "regime_exposure"] + score_cols
    ].merge(
        ohlcv[
            [
                "date",
                "symbol",
                "is_lock_off",
                "fwd_ret_off_gross",
                "fwd_ret_off",
                "fwd_excess_off",
            ]
        ],
        on=["date", "symbol"],
        how="inner",
    )
    joined = joined[~joined["is_lock_off"].fillna(False)].copy()

    # Daily top20 binary on official excess return
    elig_off = joined["fwd_excess_off"].notna()
    pct_off = joined.loc[elig_off].groupby("date")["fwd_excess_off"].rank(pct=True)
    joined["y_top20_off"] = np.nan
    joined.loc[elig_off, "y_top20_off"] = (pct_off >= 0.80).astype(float).to_numpy()

    rows = []
    for mname, scol in [
        ("Old_Naive_RawRally_Logit", "score_Old_Naive_RawRally_Logit"),
        ("Solved_Stationary_Logit", "score_Solved_Stationary_Logit"),
        ("Solved_Purged_Ridge", "score_Solved_Purged_Ridge"),
        ("Solved_ClosedForm_SupplyDemand", "score_Solved_ClosedForm_SupplyDemand"),
    ]:
        sub = joined[["date", scol, "fwd_excess_off", "fwd_ret_off", "y_top20_off"]].dropna()
        ics = _daily_spearman_ics(sub, scol, "fwd_excess_off")
        ic_arr = ics.to_numpy(dtype=float)

        pct = sub.groupby("date")[scol].rank(pct=True)
        d10 = sub.loc[pct > 0.90].groupby("date").agg(
            exc=("fwd_excess_off", "mean"), net=("fwd_ret_off", "mean")
        )
        d1 = sub.loc[pct <= 0.10].groupby("date").agg(exc=("fwd_excess_off", "mean"))
        dj = d10.join(d1, lsuffix="_10", rsuffix="_1", how="inner")

        auc = _roc_auc_exact(
            sub["y_top20_off"].to_numpy(dtype=int), sub[scol].to_numpy(dtype=float)
        )
        rows.append(
            {
                "model": mname,
                "official_1yr_ic": round(float(ic_arr.mean()), 4),
                "ic_tstat_nw": round(newey_west_tstat(ic_arr, max_lag=horizon - 1), 2),
                "official_top20_auc": round(auc, 4),
                "d10_minus_d1_excess_%": round(float((dj["exc_10"] - dj["exc_1"]).mean()) * 100, 2),
                "d10_avg_net_ret_%": round(float(dj["net"].mean()) * 100, 2),
                "valid_days": len(ic_arr),
            }
        )
    return pd.DataFrame(rows)


# ---------------------------------------------------------------------------
# 7. Main Execution
# ---------------------------------------------------------------------------

def main() -> None:
    t0 = time.time()
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    print("Step 1/5: Loading 5-year common equities & broad-broker primitives...")
    fund_df = load_fundamentals(DB_PATH)
    panel, meta = load_5yr_floorsheet_panel(ALLTIME_DIR, fund_df)
    print(f"  Equities={meta['kept']} | Excluded={meta['excluded']} | Rows={len(panel):,}")

    print("\nStep 2/5: Engineering solved supply-demand features, macro breadth, & stationary targets...")
    df, macro = build_solved_panel(panel)
    print(
        f"  Eligible rows={df['is_eligible'].sum():,} | "
        f"Macro exposure distribution (2023–2026): "
        f"{macro[macro['date'] >= '2023-01-01']['regime_exposure'].value_counts().to_dict()}"
    )

    new_ic = audit_new_features_ic(df, horizon=20)
    new_ic.to_csv(OUT_DIR / "new_features_ic_20d.csv", index=False)
    print("\n--- New & Core Supply-Demand Features (20d Univariate IC) ---")
    print(new_ic.to_string(index=False))

    print("\nStep 3/5: Running purged expanding-window OOS models (2023–2026)...")
    oos_df, oos_eval, ridge_weights = generate_oos_predictions(df, horizon=20)
    oos_eval.to_csv(OUT_DIR / "oos_model_comparison_by_year.csv", index=False)
    ridge_weights.to_csv(OUT_DIR / "ridge_weights_by_year.csv", index=False)
    print("\n--- Purged OOS Model Comparison (2023–2026 & Yearly) ---")
    print(oos_eval.to_string(index=False))
    print("\n--- Learned Ridge Weights Stability Across Expanding Years ---")
    print(ridge_weights.to_string(index=False))

    print("\nStep 4/5: Running 20-Tranche-Averaged Realistic Portfolio Simulator (2023–2026)...")
    port_configs = [
        ("Benchmark_EW_NEPSE", None, False),
        ("Naive_5Pillar_AlwaysIn", "score_Naive_5Pillar", False),
        ("Old_Naive_RawRally_AlwaysIn", "score_Old_Naive_RawRally_Logit", False),
        ("Solved_Ridge_AlwaysIn", "score_Solved_Purged_Ridge", False),
        ("Solved_ClosedForm_AlwaysIn", "score_Solved_ClosedForm_SupplyDemand", False),
        ("Solved_Ridge_RegimeGated", "score_Solved_Purged_Ridge", True),
        ("Solved_ClosedForm_RegimeGated", "score_Solved_ClosedForm_SupplyDemand", True),
    ]
    port_rows = []
    for pname, scol, gated in port_configs:
        res = simulate_20_tranche_portfolio(oos_df, scol, use_regime_gate=gated)
        port_rows.append({"portfolio": pname, **res})
    port_df = pd.DataFrame(port_rows)
    port_df.to_csv(OUT_DIR / "portfolio_equity_summary.csv", index=False)
    print("\n--- 20-Tranche-Averaged Walk-Forward Portfolio Performance (2023–2026 Net of Fees) ---")
    print(port_df.to_string(index=False))

    print("\nStep 5/5: Running 1-Year Official SQLite Close Parity Check (2025-11-10 to 2026-12-08)...")
    parity_df = run_official_1yr_parity(oos_df, DB_PATH, horizon=20)
    parity_df.to_csv(OUT_DIR / "official_1yr_ohlcv_parity.csv", index=False)
    print("\n--- 1-Year Official Close OOS Parity Check ---")
    print(parity_df.to_string(index=False))

    print(f"\nCompleted in {time.time() - t0:.1f}s. Outputs saved to: {OUT_DIR}")


if __name__ == "__main__":
    main()
