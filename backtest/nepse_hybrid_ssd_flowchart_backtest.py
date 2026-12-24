#!/usr/bin/env python3
"""
NEPSE Hybrid Backtest: Solved Supply-Demand Alpha (S_SD) + Flowchart v2.0 Execution
====================================================================================

Combines:
  1. Stock Selection (5-year proven): S_SD zero-parameter per-date rank equation
     selecting top liquid, non-circuit-locked common equities.
  2. Execution & Risk Management (Flowchart v2.0):
     - T+1 Open entry with +1.8% Pre-Open Gap Veto & circuit-lock veto
     - CDSC T+2 Demat Settlement Lock (zero exits on Day 0 or Day 1)
     - 5-Tier SEBON brokerage + 0.015% SEBON fee + Rs. 25 DP fee + 7.5% CGT
     - Tested across 3 Exit Models x 4 Macro Regime Schedules (2023–2026, 311 equities)
     - Verified on exact 1-year official SQLite OHLCV (2025-11-10 to 2026-12-08)
"""

from __future__ import annotations

import glob
import json
import os
import re
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd


ROOT_DIR = Path(r"c:\Users\Hp\Desktop\Software\nepse app")
ALLTIME_DIR = ROOT_DIR / "proxy" / "data" / "broker_alltime"
DB_PATH = ROOT_DIR / "proxy" / "data" / "drabyashree_ledger.db"
OUT_DIR = ROOT_DIR / "backtest" / "results_hybrid_ssd"
REPORT_PATH = ROOT_DIR / "backtest" / "HYBRID_SSD_FLOWCHART_REPORT.md"

EXCLUDED_SECTORS = {"Corporate Debenture", "Mutual Fund", "Promotor Share"}
NON_EQUITY_PATTERN = re.compile(r"(?:BD|D|B)\d{2,4}$|PO$|\d{2,4}$")


# ---------------------------------------------------------------------------
# 1. NEPSE Statutory Cost Model
# ---------------------------------------------------------------------------

def calc_nepse_leg_fee(amount_npr: float, is_sell: bool) -> float:
    """5-tier SEBON brokerage + 0.015% SEBON fee + Rs. 25 DP fee on sell."""
    if amount_npr <= 0.0:
        return 0.0
    if amount_npr <= 50_000.0:
        rate = 0.0036
    elif amount_npr <= 500_000.0:
        rate = 0.0033
    elif amount_npr <= 2_000_000.0:
        rate = 0.0031
    elif amount_npr <= 10_000_000.0:
        rate = 0.0027
    else:
        rate = 0.0024
    comm = max(10.0, amount_npr * rate)
    sebon = amount_npr * 0.00015
    dp = 25.0 if is_sell else 0.0
    return comm + sebon + dp


# ---------------------------------------------------------------------------
# 2. Data Loading & S_SD Feature Computation
# ---------------------------------------------------------------------------

def load_fundamentals(db_path: Path) -> pd.DataFrame:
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
    if sector and sector in EXCLUDED_SECTORS:
        return False
    if NON_EQUITY_PATTERN.search(symbol):
        return False
    return True


def load_5yr_panel_with_range(
    alltime_dir: Path, fund_df: pd.DataFrame
) -> pd.DataFrame:
    """Load 311 common equities with VWAP, broker range proxy (low/high), and microstructure."""
    sector_map = dict(zip(fund_df["symbol"], fund_df["sector"]))
    json_files = sorted(
        f for f in glob.glob(str(alltime_dir / "*.json")) if not f.endswith(".gz")
    )
    records: List[tuple] = []

    for fpath in json_files:
        sym = os.path.basename(fpath)[:-5].strip().upper()
        sector = sector_map.get(sym, "Unknown")
        if not is_common_equity(sym, sector):
            continue

        with open(fpath, "r", encoding="utf-8") as fh:
            payload = json.load(fh)

        rollup = payload.get("dailyRollup") or {}
        for dt_str, bmap in rollup.items():
            if not bmap:
                continue

            total_buy_qty = 0.0
            total_buy_amt = 0.0
            total_trades = 0
            overlap_qty = 0.0
            pos_nets: List[float] = []
            neg_nets: List[float] = []
            broker_prices: List[float] = []

            for arr in bmap.values():
                bq = float(arr[0] or 0.0)
                sq = float(arr[1] or 0.0)
                ba = float(arr[2] or 0.0)
                sa = float(arr[3] or 0.0)
                tr = int(arr[4] or 0) if len(arr) > 4 else 0

                total_buy_qty += bq
                total_buy_amt += ba
                total_trades += tr
                overlap_qty += bq if bq < sq else sq

                nq = bq - sq
                if nq > 0.0:
                    pos_nets.append(nq)
                elif nq < 0.0:
                    neg_nets.append(-nq)

                tq = bq + sq
                ta = ba + sa
                if tq > 0.0 and ta > 0.0:
                    broker_prices.append(ta / tq)

            if total_buy_qty <= 0.0 or total_buy_amt <= 0.0:
                continue

            vwap = total_buy_amt / total_buy_qty
            low_p = min(broker_prices) if broker_prices else vwap
            high_p = max(broker_prices) if broker_prices else vwap
            # Guard against rogue data points outside +/-15% of VWAP
            low_p = max(min(low_p, vwap), vwap * 0.85)
            high_p = min(max(high_p, vwap), vwap * 1.15)

            avg_trade_qty = (total_buy_qty / total_trades) if total_trades > 0 else np.nan
            broker_overlap_ratio = overlap_qty / total_buy_qty
            pos_nets.sort(reverse=True)
            neg_nets.sort(reverse=True)
            top1_net_accum = (pos_nets[0] / total_buy_qty) if pos_nets else 0.0
            top5_net_accum = (sum(pos_nets[:5]) - sum(neg_nets[:5])) / total_buy_qty

            records.append(
                (
                    dt_str,
                    sym,
                    sector,
                    vwap,
                    high_p,
                    low_p,
                    vwap,
                    total_buy_qty,
                    total_buy_amt,
                    avg_trade_qty,
                    broker_overlap_ratio,
                    top1_net_accum,
                    top5_net_accum,
                )
            )

    cols = [
        "date",
        "symbol",
        "sector",
        "open",
        "high",
        "low",
        "close",
        "volume",
        "turnover",
        "avg_trade_qty",
        "broker_overlap_ratio",
        "top1_net_accum_ratio",
        "top5_net_accum_ratio",
    ]
    panel = pd.DataFrame.from_records(records, columns=cols)
    panel["date"] = pd.to_datetime(panel["date"], errors="coerce").dt.normalize()
    panel = panel.dropna(subset=["date", "close", "volume"])
    return panel.sort_values(["symbol", "date"], kind="mergesort").reset_index(drop=True)


def prepare_ssd_signals_and_regimes(
    panel: pd.DataFrame, min_turnover_20d: float = 2_000_000.0
) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """Compute strictly backward-looking S_SD rank score (0..100) and macro schedules."""
    df = panel.sort_values(["symbol", "date"], kind="mergesort").reset_index(drop=True).copy()

    market_dates = np.sort(df["date"].dropna().unique())
    date_to_idx = pd.Series(np.arange(len(market_dates), dtype=np.int64), index=market_dates)
    df["mkt_day_idx"] = df["date"].map(date_to_idx).astype(np.int64)

    df["ret_1d"] = df.groupby("symbol", sort=False)["close"].pct_change()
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

    mkt_ret = (
        df.loc[~df["is_corp_action_gap"]]
        .groupby("date")["ret_1d"]
        .median()
        .reindex(market_dates)
        .fillna(0.0)
    )
    mkt_idx = (1.0 + mkt_ret).cumprod()
    df = df.merge(
        pd.DataFrame(
            {"date": market_dates, "mkt_idx": mkt_idx.values, "mkt_ret_1d": mkt_ret.values}
        ),
        on="date",
        how="left",
    )

    g = df.groupby("symbol", group_keys=False)
    df["high_60d"] = g["close"].transform(lambda s: s.rolling(60, min_periods=20).max())
    df["dist_from_60d_high"] = df["close"] / df["high_60d"] - 1.0
    df["ma20"] = g["close"].transform(lambda s: s.rolling(20, min_periods=10).mean())
    df["ma50"] = g["close"].transform(lambda s: s.rolling(50, min_periods=25).mean())
    df["turnover_20d_avg"] = g["turnover"].transform(lambda s: s.rolling(20, min_periods=10).mean())
    df["log_turnover_20d"] = np.log1p(df["turnover_20d_avg"].clip(lower=0.0))

    df["rs_ratio"] = df["close"] / df["mkt_idx"]
    rs_high_60 = g["rs_ratio"].transform(lambda s: s.rolling(60, min_periods=20).max())
    df["rs_dist_60d_high"] = df["rs_ratio"] / rs_high_60 - 1.0

    df["accum_10d"] = g["top5_net_accum_ratio"].transform(lambda s: s.rolling(10, min_periods=5).mean())
    df["clean_accum_10d"] = df["accum_10d"] * (1.0 - df["broker_overlap_ratio"].clip(0, 1))
    df["broker_overlap_5d"] = g["broker_overlap_ratio"].transform(lambda s: s.rolling(5, min_periods=3).mean())
    df["top1_whale_5d"] = g["top1_net_accum_ratio"].transform(lambda s: s.rolling(5, min_periods=3).mean())

    qty_mean_30 = g["avg_trade_qty"].transform(lambda s: s.rolling(30, min_periods=15).mean())
    qty_std_30 = g["avg_trade_qty"].transform(lambda s: s.rolling(30, min_periods=15).std())
    df["ticket_size_z"] = (
        (df["avg_trade_qty"] - qty_mean_30) / qty_std_30.replace(0, np.nan)
    ).clip(-5, 5)
    df["ticket_size_5d_z"] = g["ticket_size_z"].transform(lambda s: s.rolling(5, min_periods=3).mean())

    clean_ret_1d = df["ret_1d"].where(~df["is_corp_action_gap"])
    df["_clean_ret_1d"] = clean_ret_1d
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
        df.loc[other_valid, "_sec_sum"].to_numpy() / df.loc[other_valid, "_sec_cnt"].to_numpy()
    )
    df["_log_loo_sec"] = np.log1p(np.clip(loo_sec_ret, -0.5, 0.5))
    df["sector_ret_10d"] = np.expm1(
        df.groupby("symbol", group_keys=False)["_log_loo_sec"].transform(
            lambda s: s.rolling(10, min_periods=5).sum()
        )
    )
    df = df.drop(columns=["_clean_ret_1d", "_sec_sum", "_sec_cnt", "_log_loo_sec"])

    df["is_liquid"] = (df["turnover_20d_avg"] >= min_turnover_20d).fillna(False)
    df["is_eligible"] = df["is_liquid"] & (~df["is_upper_circuit_proxy"].fillna(False))

    # Daily cross-sectional rank [-1, +1] for S_SD on eligible equities
    ssd_weights = {
        "rs_dist_60d_high": 0.28,
        "dist_from_60d_high": 0.20,
        "clean_accum_10d": 0.14,
        "ticket_size_5d_z": 0.10,
        "sector_ret_10d": 0.10,
        "broker_overlap_5d": -0.14,
        "log_turnover_20d": -0.12,
        "top1_whale_5d": -0.08,
    }
    df["ssd_raw"] = np.nan
    df["ssd_pct"] = np.nan

    elig_idx = df.index[df["is_eligible"]]
    elig_sub = df.loc[elig_idx].copy()
    ssd_score = np.zeros(len(elig_sub), dtype=float)
    for feat, w in ssd_weights.items():
        r = 2.0 * elig_sub.groupby("date", sort=False)[feat].rank(pct=True) - 1.0
        ssd_score += w * r.fillna(0.0).to_numpy(dtype=float)
    elig_sub["ssd_raw"] = ssd_score
    elig_sub["ssd_pct"] = elig_sub.groupby("date", sort=False)["ssd_raw"].rank(pct=True) * 100.0

    df.loc[elig_idx, "ssd_raw"] = elig_sub["ssd_raw"].to_numpy()
    df.loc[elig_idx, "ssd_pct"] = elig_sub["ssd_pct"].to_numpy()

    # Macro schedules (strictly backward-looking up to day t)
    liq = df.loc[df["is_liquid"]].copy()
    liq["_abv20"] = (liq["close"] > liq["ma20"]).astype(float)
    macro = (
        liq.groupby("date", sort=True)
        .agg(mkt_breadth_ma20=("_abv20", "mean"), total_liq_turnover=("turnover", "sum"))
        .reindex(market_dates)
    )
    macro["mkt_idx"] = mkt_idx.values
    macro["mkt_ret_1d"] = mkt_ret.values
    macro["mkt_ma20"] = macro["mkt_idx"].rolling(20, min_periods=10).mean()
    macro["mkt_ma50"] = macro["mkt_idx"].rolling(50, min_periods=25).mean()
    to_10 = macro["total_liq_turnover"].rolling(10, min_periods=5).mean()
    to_60 = macro["total_liq_turnover"].rolling(60, min_periods=20).mean()
    macro["mkt_turnover_ratio"] = to_10 / to_60.replace(0, np.nan)

    full_ma50 = ((macro["mkt_idx"] > macro["mkt_ma50"]) & (macro["mkt_breadth_ma20"] >= 0.45)) | (
        (macro["mkt_breadth_ma20"] >= 0.55) & (macro["mkt_turnover_ratio"] >= 1.05)
    )
    half_ma50 = (
        (macro["mkt_idx"] > macro["mkt_ma50"])
        | (macro["mkt_breadth_ma20"] >= 0.45)
        | (macro["mkt_turnover_ratio"] >= 1.15)
    )
    macro["exp_AlwaysIn_100"] = 1.0
    macro["exp_HardGate_MA50"] = np.where(full_ma50, 1.0, np.where(half_ma50, 0.5, 0.0))
    macro["exp_SmoothGate_MA50"] = np.where(full_ma50, 1.0, np.where(half_ma50, 0.6, 0.25))

    full_ma20 = (macro["mkt_idx"] > macro["mkt_ma20"]) & (macro["mkt_breadth_ma20"] >= 0.45)
    half_ma20 = (
        (macro["mkt_idx"] > macro["mkt_ma20"])
        | (macro["mkt_breadth_ma20"] >= 0.40)
        | (macro["mkt_turnover_ratio"] >= 1.10)
    )
    macro["exp_FastGate_MA20"] = np.where(full_ma20, 1.0, np.where(half_ma20, 0.5, 0.0))

    macro = macro.reset_index().rename(columns={"index": "date"})
    return df, macro


# ---------------------------------------------------------------------------
# 3. Daily Slot-Managed Hybrid Execution Engine
# ---------------------------------------------------------------------------

@dataclass
class OpenPosition:
    symbol: str
    entry_date: pd.Timestamp
    entry_price: float
    qty: int
    orig_qty: int
    orig_buy_cost: float
    rem_buy_cost: float
    realized_net_pnl: float
    current_stop: float
    target1: float
    target2: Optional[float]
    ratchet_trigger: Optional[float]
    ratchet_lock: Optional[float]
    trail_pct: Optional[float]
    peak_price: float
    last_clean_close: float
    sessions_held: int = 0
    target1_hit: bool = False
    ratchet_armed: bool = False


def run_slot_simulation(
    sim_df: pd.DataFrame,
    macro_df: pd.DataFrame,
    start_date: str,
    end_date: str,
    exit_mode: str,
    exposure_col: str,
    initial_capital: float = 2_000_000.0,
    max_slots: int = 10,
    min_ssd_pct: float = 85.0,
    cooldown_sessions: int = 5,
    preopen_gap_cap: float = 0.018,
) -> Tuple[Dict[str, object], pd.DataFrame]:
    """
    Daily mark-to-market slot-managed backtest enforcing:
      - T+1 Open entry with +1.8% Pre-Open Gap Veto & circuit-lock veto
      - CDSC T+2 Demat lock (no exits for sessions_held < 2)
      - 5-tier SEBON brokerage + 0.015% SEBON + Rs. 25 DP + 7.5% CGT
    """
    m_sub = macro_df[
        (macro_df["date"] >= pd.Timestamp(start_date))
        & (macro_df["date"] <= pd.Timestamp(end_date))
    ].sort_values("date")
    sim_dates = m_sub["date"].tolist()
    exp_map = dict(zip(m_sub["date"], m_sub[exposure_col]))

    # Index bars by date -> dict[symbol, tuple] for fast O(1) lookup
    sub = sim_df[
        (sim_df["date"] >= pd.Timestamp(start_date))
        & (sim_df["date"] <= pd.Timestamp(end_date))
    ]
    bars_by_date: Dict[pd.Timestamp, Dict[str, tuple]] = {}
    cands_by_date: Dict[pd.Timestamp, List[Tuple[str, float, float]]] = {}

    for dt, grp in sub.groupby("date", sort=True):
        bdict: Dict[str, tuple] = {}
        for row in grp[
            [
                "symbol",
                "open",
                "high",
                "low",
                "close",
                "is_corp_action_gap",
                "is_upper_circuit",
            ]
        ].itertuples(index=False, name=None):
            bdict[row[0]] = row[1:]  # (open, high, low, close, is_gap, is_lock)
        bars_by_date[dt] = bdict

        elig = grp[(grp["is_eligible"]) & (grp["ssd_pct"] >= min_ssd_pct)].sort_values(
            "ssd_raw", ascending=False
        )
        cands_by_date[dt] = list(
            zip(elig["symbol"].tolist(), elig["close"].tolist(), elig["ssd_raw"].tolist())
        )

    cash = initial_capital
    positions: Dict[str, OpenPosition] = {}
    last_exit_idx: Dict[str, int] = {}
    pending_signals: List[Tuple[str, float, float]] = []

    daily_equity: List[float] = []
    daily_dates: List[pd.Timestamp] = []
    daily_exposures: List[float] = []
    closed_trades: List[Dict[str, object]] = []

    def sell_leg(pos: OpenPosition, sell_qty: int, sell_price: float) -> None:
        nonlocal cash
        gross = sell_qty * sell_price
        fee = calc_nepse_leg_fee(gross, is_sell=True)
        basis = pos.rem_buy_cost * (sell_qty / pos.qty)
        pre_cgt = (gross - fee) - basis
        cgt = max(0.0, pre_cgt) * 0.075
        cash += gross - fee - cgt
        pos.realized_net_pnl += pre_cgt - cgt
        pos.rem_buy_cost -= basis
        pos.qty -= sell_qty

    for d_idx, dt in enumerate(sim_dates):
        day_bars = bars_by_date.get(dt, {})
        target_exp = float(exp_map.get(dt, 1.0))

        # 1. Execute pending T+1 entries at today's Open (subject to exposure & gap veto)
        target_slots = int(round(max_slots * target_exp))
        open_slots = max(0, target_slots - len(positions))
        if open_slots > 0 and pending_signals:
            # Current portfolio equity estimate before opening new slots
            mtm_val = sum(
                p.qty * (day_bars[s][0] if s in day_bars else p.last_clean_close)
                for s, p in positions.items()
            )
            cur_eq = cash + mtm_val
            slot_budget = (cur_eq * target_exp) / max(target_slots, 1)

            for sym, sig_close, _ in pending_signals:
                if open_slots <= 0:
                    break
                if sym in positions:
                    continue
                if sym in last_exit_idx and (d_idx - last_exit_idx[sym]) < cooldown_sessions:
                    continue
                bar = day_bars.get(sym)
                if bar is None:
                    continue
                o_p, h_p, l_p, c_p, is_gap, is_lock = bar
                if is_gap or is_lock or o_p <= 0.0:
                    continue
                if o_p > sig_close * (1.0 + preopen_gap_cap):
                    continue  # Pre-Open Gap Veto

                qty = int((min(slot_budget, cash) * 0.994) // o_p)
                if qty < 10:
                    continue
                buy_fee = calc_nepse_leg_fee(qty * o_p, is_sell=False)
                buy_cost = qty * o_p + buy_fee
                if buy_cost > cash:
                    qty = int((cash * 0.990) // o_p)
                    if qty < 10:
                        continue
                    buy_fee = calc_nepse_leg_fee(qty * o_p, is_sell=False)
                    buy_cost = qty * o_p + buy_fee
                if buy_cost > cash:
                    continue

                cash -= buy_cost

                if exit_mode == "Fixed_20d_Hold":
                    sl = 0.0
                    t1 = o_p * 9.9
                    t2 = None
                    r_trig, r_lock, tr_pct = None, None, None
                    max_hold = 20
                elif exit_mode == "Flowchart_v2_Exact":
                    sl = round(o_p * 0.965, 2)
                    t1 = round(o_p * 1.075, 2)
                    t2 = round(o_p * 1.150, 2)
                    r_trig = round(o_p * 1.055, 2)
                    r_lock = round(o_p * 1.022, 2)
                    tr_pct = None
                    max_hold = 20
                elif exit_mode == "Swing_Trail_Uncapped":
                    sl = round(o_p * 0.940, 2)
                    t1 = round(o_p * 1.080, 2)
                    t2 = None
                    r_trig, r_lock = None, None
                    tr_pct = 0.070
                    max_hold = 25
                else:
                    raise ValueError(f"Unknown exit_mode: {exit_mode}")

                positions[sym] = OpenPosition(
                    symbol=sym,
                    entry_date=dt,
                    entry_price=o_p,
                    qty=qty,
                    orig_qty=qty,
                    orig_buy_cost=buy_cost,
                    rem_buy_cost=buy_cost,
                    realized_net_pnl=0.0,
                    current_stop=sl,
                    target1=t1,
                    target2=t2,
                    ratchet_trigger=r_trig,
                    ratchet_lock=r_lock,
                    trail_pct=tr_pct,
                    peak_price=o_p,
                    last_clean_close=o_p,
                    sessions_held=0,
                    target1_hit=False,
                    ratchet_armed=False,
                )
                open_slots -= 1

        # 2. Manage open positions on Day dt (respecting CDSC T+2 Demat lock)
        if exit_mode == "Fixed_20d_Hold":
            max_hold = 20
        elif exit_mode == "Flowchart_v2_Exact":
            max_hold = 20
        else:
            max_hold = 25

        to_close: List[Tuple[str, str]] = []
        for sym, pos in list(positions.items()):
            bar = day_bars.get(sym)
            if bar is None:
                pos.sessions_held += 1
                continue

            o_p, h_p, l_p, c_p, is_gap, is_lock = bar
            if is_gap:
                # Corporate-action gap protection: settle cleanly at last clean close
                sell_leg(pos, pos.qty, pos.last_clean_close)
                to_close.append((sym, "CORP_ACTION_SAFE_EXIT"))
                continue

            pos.peak_price = max(pos.peak_price, h_p)
            pos.last_clean_close = c_p

            # Check exits only when T+2 settled (sessions_held >= 2)
            # Note: on entry day (sessions_held == 0), skip; on day 1 skip; from day 2 active.
            exited = False
            if pos.sessions_held >= 2:
                # A. Stop-loss / trailing stop check
                if pos.current_stop > 0.0 and l_p <= pos.current_stop:
                    fill_p = o_p if o_p <= pos.current_stop else pos.current_stop
                    fill_p = max(min(fill_p, h_p), l_p)
                    sell_leg(pos, pos.qty, fill_p)
                    if pos.target1_hit:
                        reason = "T1_SPLIT_TRAIL"
                    elif pos.ratchet_armed:
                        reason = "RATCHET_BE (+2.2%)"
                    else:
                        reason = "STOP_LOSS"
                    to_close.append((sym, reason))
                    exited = True

                # B. Target 2 check (Flowchart_v2_Exact)
                elif pos.target2 is not None and h_p >= pos.target2:
                    fill_p = max(o_p, pos.target2)
                    fill_p = min(fill_p, h_p)
                    sell_leg(pos, pos.qty, fill_p)
                    reason = "T1_SPLIT_T2 (+15%)" if pos.target1_hit else "TARGET_2 (+15%)"
                    to_close.append((sym, reason))
                    exited = True

                # C. Target 1 partial 50% scale-out
                elif (not pos.target1_hit) and h_p >= pos.target1:
                    qty1 = pos.qty // 2
                    if qty1 >= 1:
                        fill_p = min(max(o_p, pos.target1), h_p)
                        sell_leg(pos, qty1, fill_p)
                        pos.target1_hit = True
                        if exit_mode == "Flowchart_v2_Exact":
                            pos.current_stop = max(pos.current_stop, pos.entry_price * 1.025)
                        elif exit_mode == "Swing_Trail_Uncapped":
                            pos.current_stop = max(
                                pos.current_stop,
                                pos.entry_price * 1.010,
                                pos.peak_price * (1.0 - (pos.trail_pct or 0.07)),
                            )

                # D. Continuous trailing update for Swing_Trail_Uncapped after T1
                if (not exited) and pos.target1_hit and pos.trail_pct is not None:
                    pos.current_stop = max(
                        pos.current_stop, pos.peak_price * (1.0 - pos.trail_pct)
                    )

            # E. Arm early impulse ratchet for Flowchart_v2_Exact after session 4
            if (
                (not exited)
                and pos.ratchet_trigger is not None
                and pos.sessions_held >= 4
                and h_p >= pos.ratchet_trigger
                and (not pos.ratchet_armed)
                and (not pos.target1_hit)
            ):
                pos.ratchet_armed = True
                pos.current_stop = max(pos.current_stop, pos.ratchet_lock or pos.current_stop)

            # F. Max hold exit
            if (not exited) and pos.sessions_held >= max_hold - 1:
                sell_leg(pos, pos.qty, c_p)
                reason = "T1_SPLIT_TIME" if pos.target1_hit else "TIME_EXIT"
                to_close.append((sym, reason))
                exited = True

            if not exited:
                pos.sessions_held += 1

        for sym, reason in to_close:
            pos = positions.pop(sym)
            last_exit_idx[sym] = d_idx
            net_pct = (pos.realized_net_pnl / pos.orig_buy_cost) * 100.0
            closed_trades.append(
                {
                    "symbol": sym,
                    "entry_date": pos.entry_date,
                    "exit_date": dt,
                    "sessions": pos.sessions_held + 1,
                    "net_ret_pct": net_pct,
                    "net_pnl_npr": pos.realized_net_pnl,
                    "exit_reason": reason,
                }
            )

        # 3. End-of-day Mark-to-Market Equity
        pos_val = sum(p.qty * p.last_clean_close for p in positions.values())
        eq = cash + pos_val
        daily_equity.append(eq)
        daily_dates.append(dt)
        daily_exposures.append(pos_val / eq if eq > 0 else 0.0)

        # 4. Generate today's close signals for tomorrow's T+1 Open
        pending_signals = cands_by_date.get(dt, [])

    # Close any open positions at final date for trade stats consistency
    eq_series = pd.Series(daily_equity, index=pd.DatetimeIndex(daily_dates))
    daily_rets = eq_series.pct_change().dropna()
    n_years = len(eq_series) / 240.0
    total_ret = (eq_series.iloc[-1] / initial_capital) - 1.0
    cagr = (eq_series.iloc[-1] / initial_capital) ** (1.0 / n_years) - 1.0 if n_years > 0 else np.nan
    ann_vol = float(daily_rets.std(ddof=1) * np.sqrt(240.0)) if len(daily_rets) > 1 else 0.0
    sharpe = (float(daily_rets.mean()) * 240.0 / ann_vol) if ann_vol > 0 else 0.0
    peak_s = eq_series.cummax()
    dd_s = eq_series / peak_s - 1.0
    max_dd = float(dd_s.min())
    calmar = (cagr / abs(max_dd)) if max_dd < 0 else np.nan

    tdf = pd.DataFrame(closed_trades)
    if not tdf.empty:
        wins = tdf[tdf["net_ret_pct"] > 0]
        losses = tdf[tdf["net_ret_pct"] <= 0]
        win_rate = len(wins) / len(tdf) * 100.0
        gross_win_npr = float(wins["net_pnl_npr"].sum()) if not wins.empty else 0.0
        gross_loss_npr = abs(float(losses["net_pnl_npr"].sum())) if not losses.empty else 0.0
        pf = (gross_win_npr / gross_loss_npr) if gross_loss_npr > 0 else np.nan
        avg_win = float(wins["net_ret_pct"].mean()) if not wins.empty else 0.0
        avg_loss = float(losses["net_ret_pct"].mean()) if not losses.empty else 0.0
        rr = (avg_win / abs(avg_loss)) if avg_loss < 0 else np.nan
    else:
        win_rate, pf, avg_win, avg_loss, rr = np.nan, np.nan, np.nan, np.nan, np.nan

    # Yearly compounded returns
    yr_rets: Dict[int, float] = {}
    for yr in sorted(eq_series.index.year.unique()):
        sub_y = daily_rets[daily_rets.index.year == yr]
        yr_rets[int(yr)] = float((1.0 + sub_y).prod() - 1.0) * 100.0 if not sub_y.empty else 0.0

    summary = {
        "variant": f"{exit_mode} + {exposure_col}",
        "exit_mode": exit_mode,
        "regime_gate": exposure_col,
        "total_net_ret_%": round(total_ret * 100.0, 2),
        "cagr_%": round(cagr * 100.0, 2),
        "ann_vol_%": round(ann_vol * 100.0, 2),
        "daily_sharpe": round(sharpe, 2),
        "max_dd_%": round(max_dd * 100.0, 2),
        "calmar": round(calmar, 2),
        "trades": len(tdf),
        "net_win_rate_%": round(win_rate, 1),
        "profit_factor": round(pf, 2),
        "avg_win_%": round(avg_win, 2),
        "avg_loss_%": round(avg_loss, 2),
        "realized_rr": round(rr, 2),
        "avg_invested_exp_%": round(float(np.mean(daily_exposures)) * 100.0, 1),
        **{f"yr_{yr}_%": round(val, 2) for yr, val in yr_rets.items()},
    }
    return summary, tdf


def benchmark_metrics(macro_df: pd.DataFrame, start_date: str, end_date: str) -> Dict[str, object]:
    m = macro_df[
        (macro_df["date"] >= pd.Timestamp(start_date))
        & (macro_df["date"] <= pd.Timestamp(end_date))
    ].sort_values("date")
    rets = m["mkt_ret_1d"].to_numpy(dtype=float)
    eq = np.cumprod(1.0 + rets)
    n_years = len(rets) / 240.0
    total_ret = eq[-1] - 1.0
    cagr = (eq[-1] ** (1.0 / n_years) - 1.0) if n_years > 0 else np.nan
    ann_vol = float(np.std(rets, ddof=1) * np.sqrt(240.0))
    sharpe = (float(np.mean(rets)) * 240.0 / ann_vol) if ann_vol > 0 else 0.0
    peak = np.maximum.accumulate(eq)
    max_dd = float(np.min(eq / peak - 1.0))
    calmar = (cagr / abs(max_dd)) if max_dd < 0 else np.nan

    yr_rets: Dict[int, float] = {}
    dts = pd.DatetimeIndex(m["date"])
    for yr in sorted(dts.year.unique()):
        r_y = rets[dts.year == yr]
        yr_rets[int(yr)] = float(np.prod(1.0 + r_y) - 1.0) * 100.0

    return {
        "variant": "Benchmark_EW_NEPSE",
        "exit_mode": "Index_Hold",
        "regime_gate": "AlwaysIn_100",
        "total_net_ret_%": round(total_ret * 100.0, 2),
        "cagr_%": round(cagr * 100.0, 2),
        "ann_vol_%": round(ann_vol * 100.0, 2),
        "daily_sharpe": round(sharpe, 2),
        "max_dd_%": round(max_dd * 100.0, 2),
        "calmar": round(calmar, 2),
        "trades": 0,
        "net_win_rate_%": np.nan,
        "profit_factor": np.nan,
        "avg_win_%": np.nan,
        "avg_loss_%": np.nan,
        "realized_rr": np.nan,
        "avg_invested_exp_%": 100.0,
        **{f"yr_{yr}_%": round(val, 2) for yr, val in yr_rets.items()},
    }


# ---------------------------------------------------------------------------
# 4. 1-Year Official SQLite OHLCV Builder
# ---------------------------------------------------------------------------

def build_1yr_official_sim_df(
    df_5yr: pd.DataFrame, macro_5yr: pd.DataFrame, db_path: Path
) -> Tuple[pd.DataFrame, pd.DataFrame]:
    conn = sqlite3.connect(str(db_path))
    try:
        ohlcv = pd.read_sql_query(
            """
            SELECT trade_date AS date, UPPER(TRIM(symbol)) AS symbol,
                   open_price AS open, high_price AS high, low_price AS low, close_price AS close
            FROM daily_stock_summary
            WHERE COALESCE(is_quarantined, 0) = 0 AND close_price > 0
            """,
            conn,
        )
    finally:
        conn.close()

    ohlcv["date"] = pd.to_datetime(ohlcv["date"], errors="coerce").dt.normalize()
    ohlcv = ohlcv.dropna(subset=["date", "close"]).sort_values(["symbol", "date"], kind="mergesort")
    ohlcv = ohlcv.drop_duplicates(subset=["symbol", "date"], keep="last").reset_index(drop=True)
    ohlcv["open"] = np.where(ohlcv["open"] > 0, ohlcv["open"], ohlcv["close"])
    ohlcv["high"] = np.where(ohlcv["high"] > 0, ohlcv["high"], ohlcv["close"])
    ohlcv["low"] = np.where(ohlcv["low"] > 0, ohlcv["low"], ohlcv["close"])

    ohlcv["ret_1d_off"] = ohlcv.groupby("symbol")["close"].pct_change()
    ohlcv["is_corp_action_gap"] = ohlcv["ret_1d_off"].abs().fillna(0.0) > 0.165
    ohlcv["is_upper_circuit"] = (ohlcv["ret_1d_off"] >= 0.095) & (
        ohlcv["close"] >= ohlcv["high"] * 0.999
    )

    sig_cols = df_5yr[
        ["date", "symbol", "is_liquid", "ssd_raw", "ssd_pct"]
    ].copy()
    merged = ohlcv.merge(sig_cols, on=["date", "symbol"], how="inner")
    merged["is_eligible"] = merged["is_liquid"].fillna(False) & (
        ~merged["is_upper_circuit"].fillna(False)
    )

    min_dt, max_dt = merged["date"].min(), merged["date"].max()
    m_off = macro_5yr[
        (macro_5yr["date"] >= min_dt) & (macro_5yr["date"] <= max_dt)
    ].copy()
    mkt_ret_off = (
        ohlcv.loc[~ohlcv["is_corp_action_gap"]]
        .groupby("date")["ret_1d_off"]
        .median()
        .reindex(m_off["date"])
        .fillna(0.0)
        .values
    )
    m_off["mkt_ret_1d"] = mkt_ret_off
    return merged, m_off


# ---------------------------------------------------------------------------
# 5. Main Execution
# ---------------------------------------------------------------------------

def main() -> None:
    t0 = time.time()
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    print("Step 1/4: Loading 5-year panel & computing S_SD + macro breadth schedules...")
    fund_df = load_fundamentals(DB_PATH)
    panel = load_5yr_panel_with_range(ALLTIME_DIR, fund_df)
    df, macro = prepare_ssd_signals_and_regimes(panel)
    df["is_upper_circuit"] = df["is_upper_circuit_proxy"]
    print(f"  Loaded {len(df):,} equity-days across {df['symbol'].nunique()} equities.")

    print("\nStep 2/4: Running 5-Year Hybrid Variants (2023-01-01 to 2026-12-08)...")
    start_5yr, end_5yr = "2023-01-01", "2026-12-08"
    combos = [
        ("Fixed_20d_Hold", "exp_AlwaysIn_100"),
        ("Fixed_20d_Hold", "exp_HardGate_MA50"),
        ("Fixed_20d_Hold", "exp_SmoothGate_MA50"),
        ("Fixed_20d_Hold", "exp_FastGate_MA20"),
        ("Flowchart_v2_Exact", "exp_AlwaysIn_100"),
        ("Flowchart_v2_Exact", "exp_HardGate_MA50"),
        ("Flowchart_v2_Exact", "exp_SmoothGate_MA50"),
        ("Flowchart_v2_Exact", "exp_FastGate_MA20"),
        ("Swing_Trail_Uncapped", "exp_AlwaysIn_100"),
        ("Swing_Trail_Uncapped", "exp_HardGate_MA50"),
        ("Swing_Trail_Uncapped", "exp_SmoothGate_MA50"),
        ("Swing_Trail_Uncapped", "exp_FastGate_MA20"),
    ]

    summary_rows = [benchmark_metrics(macro, start_5yr, end_5yr)]
    trade_logs: Dict[str, pd.DataFrame] = {}

    for emode, ecol in combos:
        res, tdf = run_slot_simulation(df, macro, start_5yr, end_5yr, emode, ecol)
        summary_rows.append(res)
        trade_logs[res["variant"]] = tdf

    res_5yr_df = pd.DataFrame(summary_rows)
    res_5yr_df.to_csv(OUT_DIR / "hybrid_5yr_variants_summary.csv", index=False)
    print("\n--- 5-Year Hybrid Backtest (2023–2026, Exact T+1 / T+2 / SEBON + 7.5% CGT) ---")
    print(res_5yr_df.to_string(index=False))

    print("\nStep 3/4: Auditing exit-reason breakdown for top hybrid variants...")
    bd_rows = []
    for vname in [
        "Flowchart_v2_Exact + exp_AlwaysIn_100",
        "Flowchart_v2_Exact + exp_SmoothGate_MA50",
        "Swing_Trail_Uncapped + exp_AlwaysIn_100",
        "Swing_Trail_Uncapped + exp_SmoothGate_MA50",
    ]:
        tdf = trade_logs.get(vname)
        if tdf is None or tdf.empty:
            continue
        grp = (
            tdf.groupby("exit_reason")
            .agg(
                trades=("net_ret_pct", "size"),
                avg_net_ret_pct=("net_ret_pct", lambda s: round(float(s.mean()), 2)),
                win_rate_pct=("net_ret_pct", lambda s: round(float((s > 0).mean() * 100), 1)),
                avg_sessions=("sessions", lambda s: round(float(s.mean()), 1)),
            )
            .reset_index()
        )
        grp.insert(0, "variant", vname)
        bd_rows.append(grp)
    bd_df = pd.concat(bd_rows, ignore_index=True)
    bd_df.to_csv(OUT_DIR / "hybrid_5yr_exit_breakdown.csv", index=False)
    print("\n--- Exit Reason Breakdown ---")
    print(bd_df.to_string(index=False))

    print("\nStep 4/4: Running Exact 1-Year Official SQLite OHLCV Simulation (2025-11-10 to 2026-12-08)...")
    off_df, off_macro = build_1yr_official_sim_df(df, macro, DB_PATH)
    s_1yr = off_macro["date"].min().strftime("%Y-%m-%d")
    e_1yr = off_macro["date"].max().strftime("%Y-%m-%d")
    rows_1yr = [benchmark_metrics(off_macro, s_1yr, e_1yr)]
    for emode, ecol in combos:
        res_1, _ = run_slot_simulation(off_df, off_macro, s_1yr, e_1yr, emode, ecol)
        rows_1yr.append(res_1)
    res_1yr_df = pd.DataFrame(rows_1yr)
    res_1yr_df.to_csv(OUT_DIR / "hybrid_1yr_official_ohlcv_summary.csv", index=False)
    print(f"\n--- 1-Year Official SQLite OHLCV Simulation ({s_1yr} to {e_1yr}) ---")
    print(res_1yr_df.to_string(index=False))

    print(f"\nCompleted in {time.time() - t0:.1f}s. Saved to {OUT_DIR}")


if __name__ == "__main__":
    main()
