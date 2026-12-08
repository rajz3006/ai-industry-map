"""Store loaders (read-only): 5-min grid, daily bars, reference tables, dividend back-adjust.

Dividend policy (V1.5 §5.1, ENGINE_CONTRACT): one factor per session (<= 1, 1 after the last ex-date),
multiplied into daily AND 5-min prices of that session (open/high/low/close/vwap/close_ffill), so levels match
across timeframes. Volume is unchanged. Factor source: store/div_factors.parquet (`factor`); if missing, a
monotone step function is fitted to close_divadj / close_alpaca_split (isotonic regression, rounding-robust).
"""
from __future__ import annotations

from functools import lru_cache

import numpy as np
import pandas as pd

from .params import STORE, Params

PRICE_COLS = ("open", "high", "low", "close", "vwap")
M5_KEEP = ("ts", "session", "bar_idx", "has_trade", "open", "high", "low", "close", "volume", "vwap",
           "close_ffill", "is_half_day", "split_factor", "open_raw", "high_raw", "low_raw", "close_raw",
           "volume_raw", "vwap_raw", "trade_count")


def _m5_dir(feed: str):
    feed = feed.lower()
    if feed == "sip":
        return STORE / "m5"
    if feed == "iex":
        return STORE / "m5_iex"
    raise ValueError(f"unknown feed {feed!r}")


def _slice(df: pd.DataFrame, col: str | None, start, end) -> pd.DataFrame:
    if start is None and end is None:
        return df
    key = df.index if col is None else df[col]
    m = np.ones(len(df), bool)
    if start is not None:
        m &= np.asarray(key >= pd.Timestamp(start))
    if end is not None:
        m &= np.asarray(key <= pd.Timestamp(end))
    return df.loc[m]


# ------------------------------------------------------------------ dividend factors
def _isotonic_increasing(y: np.ndarray, w: np.ndarray) -> np.ndarray:
    """Weighted PAVA, non-decreasing fit."""
    vals, wts, cnt = [], [], []
    for yi, wi in zip(y, w):
        vals.append(yi); wts.append(wi); cnt.append(1)
        while len(vals) > 1 and vals[-2] > vals[-1]:
            v2, w2, c2 = vals.pop(), wts.pop(), cnt.pop()
            v1, w1, c1 = vals.pop(), wts.pop(), cnt.pop()
            wt = w1 + w2
            vals.append((v1 * w1 + v2 * w2) / wt); wts.append(wt); cnt.append(c1 + c2)
    return np.repeat(vals, cnt)


@lru_cache(maxsize=None)
def _div_table() -> pd.DataFrame | None:
    p = STORE / "div_factors.parquet"
    if not p.exists():
        return None
    t = pd.read_parquet(p, columns=["symbol", "session", "factor"])
    t["session"] = pd.to_datetime(t["session"]).astype("datetime64[ns]")
    return t


@lru_cache(maxsize=None)
def div_factors(symbol: str) -> pd.Series:
    """Per-session dividend back-adjust factor (<= 1, == 1 after the last ex-date), index = session date."""
    t = _div_table()
    if t is not None:
        s = t.loc[t["symbol"] == symbol].set_index("session")["factor"].sort_index()
        if len(s):
            s.index.name = "date"
            return s.astype(float)
    d = pd.read_parquet(STORE / "daily" / f"{symbol}.parquet", columns=["date", "close_divadj", "close_alpaca_split"])
    d["date"] = pd.to_datetime(d["date"]).astype("datetime64[ns]")
    r = (d["close_divadj"] / d["close_alpaca_split"]).to_numpy(float)
    w = d["close_alpaca_split"].to_numpy(float) ** 2      # rounding noise ~ 0.005 / price
    ok = np.isfinite(r)
    fit = np.ones(len(r))
    fit[ok] = np.minimum(_isotonic_increasing(r[ok], w[ok]), 1.0)
    return pd.Series(fit, index=pd.DatetimeIndex(d["date"], name="date"), name="factor")


# ------------------------------------------------------------------ bars
@lru_cache(maxsize=64)
def _load_m5_cached(symbol: str, feed: str, div_adjust: bool) -> pd.DataFrame:
    path = _m5_dir(feed) / f"{symbol}.parquet"
    df = pd.read_parquet(path)
    df = df[[c for c in M5_KEEP if c in df.columns]].copy()
    df["session"] = pd.to_datetime(df["session"]).astype("datetime64[ns]")
    df["ts"] = df["ts"].dt.tz_convert("America/New_York")
    df = df.sort_values("ts", kind="stable").reset_index(drop=True)
    df["volume"] = df["volume"].fillna(0.0).astype(float)
    if div_adjust:
        fac = div_factors(symbol).reindex(pd.DatetimeIndex(df["session"])).fillna(1.0).to_numpy(float)
    else:
        fac = np.ones(len(df))
    df["div_factor"] = fac
    df["price_factor"] = df["split_factor"].to_numpy(float) / fac     # raw = adj * price_factor
    for c in PRICE_COLS + ("close_ffill",):
        df[c] = df[c].to_numpy(float) * fac
    return df


def load_m5(symbol: str, params: Params = Params(), start=None, end=None) -> pd.DataFrame:
    """5-min RTH grid for one symbol (feed = params.feed: 'sip' -> store/m5, 'iex' -> store/m5_iex).
    One row per grid bar, RangeIndex, sorted by ts. Columns:
      ts (tz America/New_York, bar start), session (datetime64 date), bar_idx (0 = 09:30),
      has_trade, open, high, low, close, vwap (split + dividend adjusted, NaN where has_trade False),
      volume (split-adjusted, 0 where no trade), close_ffill (adjusted), is_half_day,
      split_factor, div_factor (multiplier already applied to prices),
      price_factor (= split_factor / div_factor; raw = adj * price_factor), *_raw (as traded).
    start/end: session dates (inclusive). Returned frame is a copy (safe to mutate)."""
    df = _load_m5_cached(symbol, params.feed, params.div_adjust)
    return _slice(df, "session", start, end).reset_index(drop=True).copy()


@lru_cache(maxsize=64)
def _load_daily_cached(symbol: str, div_adjust: bool) -> pd.DataFrame:
    d = pd.read_parquet(STORE / "daily" / f"{symbol}.parquet")
    d["date"] = pd.to_datetime(d["date"]).astype("datetime64[ns]")
    d = d.set_index("date").sort_index()
    d["volume"] = d["volume"].astype(float)
    if div_adjust:
        fac = div_factors(symbol).reindex(d.index).fillna(1.0).to_numpy(float)
    else:
        fac = np.ones(len(d))
    d["div_factor"] = fac
    for c in PRICE_COLS:
        d[c] = d[c].to_numpy(float) * fac
    return d


def load_daily(symbol: str, params: Params = Params(), start=None, end=None) -> pd.DataFrame:
    """Daily SIP bars, index = session date (DatetimeIndex 'date'). Columns: open high low close vwap
    (split + dividend adjusted, same per-session factor as load_m5), volume (split-adj, full consolidated day),
    div_factor, split_factor, is_half_day, close_divadj, close_alpaca_split, *_raw. Daily bars are always SIP."""
    d = _load_daily_cached(symbol, params.div_adjust)
    return _slice(d, None, start, end).copy()


# ------------------------------------------------------------------ reference tables
@lru_cache(maxsize=None)
def _load_ref_cached(name: str) -> pd.DataFrame:
    ref = STORE / "ref"
    if name == "m03_events":
        t = pd.read_csv(ref / "m03_events.csv", dtype=str)
    else:
        t = pd.read_parquet(ref / f"{name}.parquet")
    for c in ("date", "release_date", "filing_date"):
        if c in t.columns:
            t[c] = pd.to_datetime(t[c]).astype("datetime64[ns]")
    return t


def load_ref(name: str) -> pd.DataFrame:
    """store/ref/{name}.parquet (m01_vix_regime, m02_asia_fx, m03_blackout_daily, c01_earnings, c02_8k_events,
    catalyst_daily); 'm03_events' reads the csv. `date`-like columns parsed to datetime64[ns]. Returns a copy."""
    return _load_ref_cached(name).copy()


@lru_cache(maxsize=None)
def calendar() -> pd.DataFrame:
    """Sessions in the 5-min store (QQQ grid): index date, is_half_day, n_bars, close_ts (tz ET)."""
    q = _load_m5_cached("QQQ", "sip", False)
    g = q.groupby("session").agg(is_half_day=("is_half_day", "first"), n_bars=("bar_idx", "size"),
                                 last_ts=("ts", "max"))
    g["close_ts"] = g["last_ts"] + pd.Timedelta(minutes=5)
    g.index.name = "date"
    return g.drop(columns="last_ts")


def price_factor(symbol: str, params: Params = Params()) -> pd.Series:
    """Per-session as-traded scale f[sym, D] = raw (as-traded) price / adjusted price, index = session date.

    f = split_factor[D] / div_factor[D]  (adjusted = raw / split_factor * div_factor). Constant within a session,
    so it applies to every 5-min bar of D too (load_m5 also carries `price_factor`). Use raw = adj * f for
    slippage, per-share fees, breakeven offset, share counts. With params.div_adjust=False, f = split_factor.
    Example: NVDA 2016 f ~ 40 (x4 and x10 splits) / ~0.97 dividend part; 2026 f ~ 1. AVGO 2016 f ~ 10 / div."""
    d = _load_daily_cached(symbol, params.div_adjust)
    return (d["split_factor"] / d["div_factor"]).rename("price_factor")
