"""One-call feature loader with a parquet cache (cache/features/{params.feature_hash()}/).

    fs = load_features(Params(), symbols=UNIVERSE, start="2016-01-04", end="2026-12-07")
    fs.bars[sym]      -> bar_features() frame (load_m5 columns + atr5, vol_sma20, vwap_s, orl, ...), sliced
    fs.ctx[sym]       -> daily context (get_daily_ctx), index date, track assigned for params.tracks
    fs.sessions[sym]  -> session_table (open, gap, ORL, gap_block), index date
    fs.basket         -> basket_breadth over the 21 universe symbols (always all 21, regardless of `symbols`)
    fs.r01            -> r01_guard (QQQ / IEF)
    fs.gates          -> session_gates (M-01/M-02/M-03); fs.c01 -> c01_blocks long table
Features are computed on the full history and sliced afterwards, so warm-up is never cut.
Cache key = feature params hash; per-bar files are invalidated when the source parquet is newer.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import pandas as pd

from . import daily_ctx as dctx
from . import intraday as intr
from .data import _m5_dir, load_m5
from .gates import c01_blocks, session_gates
from .params import BENCHMARKS, CACHE, UNIVERSE, Params

BAR_FEATURE_COLS = ("atr5", "vol_sma20", "vwap_s", "orl", "sess_open", "prev_close", "prev_high", "body",
                    "close_loc", "green", "up", "bar_close_ts", "in_entry_window")


@dataclass
class FeatureSet:
    params: Params
    bars: dict = field(default_factory=dict)
    ctx: dict = field(default_factory=dict)
    sessions: dict = field(default_factory=dict)
    basket: pd.DataFrame | None = None
    r01: pd.DataFrame | None = None
    gates: pd.DataFrame | None = None
    c01: pd.DataFrame | None = None


def _cache_dir(params: Params):
    d = CACHE / "features" / params.feature_hash()
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_bar_features(symbol: str, params: Params = Params(), use_cache: bool = True) -> pd.DataFrame:
    """Full-history bar_features(load_m5(symbol)), cached."""
    path = _cache_dir(params) / f"{symbol}_m5.parquet"
    src = _m5_dir(params.feed) / f"{symbol}.parquet"
    if use_cache and path.exists() and path.stat().st_mtime >= src.stat().st_mtime:
        return pd.read_parquet(path)
    b = intr.bar_features(load_m5(symbol, params), params)
    if use_cache:
        b.to_parquet(path)
    return b


def get_basket_and_r01(params: Params = Params(), bars: dict | None = None, use_cache: bool = True):
    d = _cache_dir(params)
    pb, pr = d / "basket.parquet", d / "r01.parquet"
    if use_cache and pb.exists() and pr.exists():
        return pd.read_parquet(pb), pd.read_parquet(pr)
    bars = dict(bars or {})
    for s in list(UNIVERSE) + ["QQQ", "IEF"]:
        if s not in bars:
            bars[s] = get_bar_features(s, params, use_cache)
    grid = pd.DatetimeIndex(bars["QQQ"]["ts"])
    basket = intr.basket_breadth({s: bars[s] for s in UNIVERSE}, params, grid=grid)
    r01 = intr.r01_guard(bars["QQQ"], bars["IEF"], params)
    if use_cache:
        basket.to_parquet(pb); r01.to_parquet(pr)
    return basket, r01


def load_features(params: Params = Params(), symbols=UNIVERSE, start=None, end=None,
                  use_cache: bool = True, with_benchmarks: bool = False) -> FeatureSet:
    fs = FeatureSet(params=params)
    syms = list(symbols) + (list(BENCHMARKS) if with_benchmarks else [])
    full = {}
    for s in syms:
        b = get_bar_features(s, params, use_cache)
        full[s] = b
        c = dctx.get_daily_ctx(s, params, use_cache)
        st = intr.session_table(b, c, params)
        sl = slice(pd.Timestamp(start) if start else None, pd.Timestamp(end) if end else None)
        m = pd.Series(True, index=b.index)
        if start is not None:
            m &= b["session"] >= pd.Timestamp(start)
        if end is not None:
            m &= b["session"] <= pd.Timestamp(end)
        fs.bars[s] = b.loc[m].reset_index(drop=True)
        fs.ctx[s] = c.loc[sl]
        fs.sessions[s] = st.loc[sl]
    basket, r01 = get_basket_and_r01(params, full, use_cache)
    lo = pd.Timestamp(start).tz_localize("America/New_York") if start else None
    hi = (pd.Timestamp(end) + pd.Timedelta(days=1)).tz_localize("America/New_York") if end else None
    fs.basket = basket.loc[lo:hi]
    fs.r01 = r01.loc[lo:hi]
    g = session_gates(params)
    fs.gates = g.loc[pd.Timestamp(start) if start else None: pd.Timestamp(end) if end else None]
    c01 = c01_blocks(params)
    if start is not None:
        c01 = c01[c01["date"] >= pd.Timestamp(start)]
    if end is not None:
        c01 = c01[c01["date"] <= pd.Timestamp(end)]
    fs.c01 = c01.reset_index(drop=True)
    return fs
