"""Per-bar 5-min features, per-session open/gap/ORL, basket breadth, R-01 guard.

Point-in-time: atr5 and vol_sma20 are prior-bar values (known before bar t opens); VWAP, ORL and the session
open are session values through bar t inclusive. A bar without a trade (has_trade False) is never "up".
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .params import Params

_T0 = pd.Timedelta(hours=9, minutes=30)


def _hm(s: str) -> pd.Timedelta:
    hh, mm = s.split(":")
    return pd.Timedelta(hours=int(hh), minutes=int(mm))


def wilder_atr_skip(high, low, prev_close, include, n: int) -> np.ndarray:
    """Wilder ATR over the rows where include is True (others skipped). Returns the value *after* each row
    (carried forward over skipped rows), NaN until n included rows. Seed = mean of the first n TRs."""
    h, l, pc = (np.asarray(x, float) for x in (high, low, prev_close))
    tr = np.fmax(h - l, np.fmax(np.abs(h - pc), np.abs(l - pc)))   # fmax ignores NaN prev close
    inc = np.asarray(include, bool) & np.isfinite(tr)
    out = np.full(len(h), np.nan)
    k = 0; s = 0.0; a = np.nan
    for i in np.flatnonzero(inc):
        if k < n:
            s += tr[i]; k += 1
            if k == n:
                a = s / n
                out[i] = a
        else:
            a = a + (tr[i] - a) / n
            out[i] = a
    return pd.Series(out).ffill().to_numpy()


def bar_features(m5: pd.DataFrame, params: Params = Params()) -> pd.DataFrame:
    """Input: load_m5() frame (sorted by ts). Returns a copy with added per-bar columns:
      atr5 (ATR_14_5m Wilder, prior-bar value: through the last traded non-09:30 bar before t; rolls across sessions),
      vol_sma20 (mean volume of the 20 prior grid bars incl. zero-volume bars; rolls across sessions),
      vwap_s (session VWAP through bar t inclusive = cumsum(vwap*vol)/cumsum(vol)),
      orl (min low of 09:30..09:40 bars; NaN on those bars, constant from the 09:45 bar on),
      sess_open (09:30 bar open; first traded open of the session if the 09:30 bar has no trade),
      prev_close (close_ffill of bar t-1), prev_high (high of bar t-1, NaN if it had no trade),
      body (close - open), close_loc ((c-l)/(h-l), NaN if h == l), green (close > open),
      up (has_trade and close > prev_close), bar_close_ts (ts + 5 min),
      in_entry_window (bar close in [entry_start, entry_end], e.g. 09:45..15:15 -> bar starts 09:40..15:10)."""
    p = params
    df = m5.copy()
    ht = df["has_trade"].to_numpy(bool)
    o, h, l, c = (df[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    cff = df["close_ffill"].to_numpy(float)
    prev_close = np.r_[np.nan, cff[:-1]]
    bidx = df["bar_idx"].to_numpy()

    atr_after = wilder_atr_skip(h, l, prev_close, ht & (bidx != 0), p.atr5_n)
    df["atr5"] = np.r_[np.nan, atr_after[:-1]]
    vol = df["volume"].to_numpy(float)
    df["vol_sma20"] = pd.Series(vol).rolling(p.vol5_sma_n, min_periods=p.vol5_sma_n).mean().shift(1).to_numpy()

    sess = df["session"]
    pv = np.where(ht, df["vwap"].to_numpy(float) * vol, 0.0)
    cpv = pd.Series(pv).groupby(sess.to_numpy()).cumsum().to_numpy()
    cv = pd.Series(np.where(ht, vol, 0.0)).groupby(sess.to_numpy()).cumsum().to_numpy()
    with np.errstate(invalid="ignore", divide="ignore"):
        df["vwap_s"] = np.where(cv > 0, cpv / np.where(cv > 0, cv, 1), np.nan)

    n_orl = int((_hm(p.orl_end) - _T0) / pd.Timedelta(minutes=5))
    in_or = bidx < n_orl
    orl_s = pd.Series(np.where(in_or, l, np.nan)).groupby(sess.to_numpy()).transform("min").to_numpy()
    df["orl"] = np.where(in_or, np.nan, orl_s)

    open0 = pd.Series(np.where(bidx == 0, o, np.nan)).groupby(sess.to_numpy()).transform("max").to_numpy()
    first_open = pd.Series(np.where(ht, o, np.nan)).groupby(sess.to_numpy()).transform("first").to_numpy()
    df["sess_open"] = np.where(np.isfinite(open0), open0, first_open)

    df["prev_close"] = prev_close
    df["prev_high"] = np.r_[np.nan, h[:-1]]
    df["body"] = c - o
    rng = h - l
    with np.errstate(invalid="ignore", divide="ignore"):
        df["close_loc"] = np.where(rng > 0, (c - l) / np.where(rng > 0, rng, 1), np.nan)
    df["green"] = ht & (c > o)
    with np.errstate(invalid="ignore"):
        df["up"] = ht & (c > prev_close)
    df["bar_close_ts"] = df["ts"] + pd.Timedelta(minutes=5)
    tod = df["bar_close_ts"] - df["bar_close_ts"].dt.normalize()
    df["in_entry_window"] = ((tod >= _hm(p.entry_start)) & (tod <= _hm(p.entry_end))).to_numpy()
    return df


def session_table(bars: pd.DataFrame, ctx: pd.DataFrame, params: Params = Params()) -> pd.DataFrame:
    """Per session D (index date): sess_open, pdc (ctx), gap_pct (= sess_open/pdc - 1), big_gap (|gap| >= 1%),
    orl, orl_ok (finite), gap_up_max (ctx), gap_block (gap up and sess_open > gap_up_max; NaN gap_up_max = no
    resistance overhead -> no filter, lead Q12), gap_block_applies (track in params.gap_filter_tracks)."""
    g = bars.groupby("session").agg(sess_open=("sess_open", "first"), orl=("orl", "last"))
    g.index = pd.DatetimeIndex(g.index, name="date")
    g = g.join(ctx[["pdc", "gap_up_max", "track"]], how="left")
    g["gap_pct"] = g["sess_open"] / g["pdc"] - 1.0
    g["big_gap"] = g["gap_pct"].abs() >= params.gap_threshold
    g["orl_ok"] = np.isfinite(g["orl"])
    gum = g["gap_up_max"].to_numpy(float)
    so = g["sess_open"].to_numpy(float)
    with np.errstate(invalid="ignore"):
        g["gap_block"] = np.isfinite(gum) & (g["gap_pct"].to_numpy() > 0) & (so > gum)
    g["gap_block_applies"] = g["gap_block"] & g["track"].isin(list(params.gap_filter_tracks))
    return g.drop(columns=["track"])


def basket_breadth(bars_by_symbol: dict, params: Params = Params(), grid: pd.DatetimeIndex | None = None) -> pd.DataFrame:
    """bars_by_symbol: {sym: bar_features() frame} for the basket (the 21 universe symbols present).
    Index ts (union grid, or `grid`). Columns: up_count (symbols with has_trade and close > prior close),
    active_count (symbols with a grid row at ts = listed that session; ARM from 2023-09-14),
    threshold (ceil(13/21 x active), exact integer math), breadth_ok (up_count >= threshold)."""
    if grid is None:
        grid = pd.DatetimeIndex(sorted(set().union(*[set(b["ts"]) for b in bars_by_symbol.values()])))
    up = np.zeros(len(grid), np.int64)
    act = np.zeros(len(grid), np.int64)
    for _sym, b in bars_by_symbol.items():
        pos = grid.get_indexer(pd.DatetimeIndex(b["ts"]))
        ok = pos >= 0
        act[pos[ok]] += 1
        up[pos[ok]] += b["up"].to_numpy(bool)[ok].astype(np.int64)
    thr = params.breadth_threshold(act)
    out = pd.DataFrame({"up_count": up, "active_count": act, "threshold": thr,
                        "breadth_ok": (up >= thr) & (act > 0)}, index=grid)
    out.index.name = "ts"
    return out


def r01_guard(qqq: pd.DataFrame, ief: pd.DataFrame, params: Params = Params()) -> pd.DataFrame:
    """Input: bar_features() of QQQ and IEF. Index ts (QQQ grid). Evaluated at bar t close:
      qqq_close (close_ffill), qqq_vwap (session VWAP through t), qqq_atr5 (prior-bar ATR_14_5m),
      qqq_ok = qqq_close >= qqq_vwap - 1.5 x qqq_atr5 (True if inputs missing? no -> False),
      ief_decline = 1 - ief close_ffill / ief 09:30 open (lead Q3), ief_ok = ief_decline <= 0.45%,
      r01_ok = qqq_ok and ief_ok."""
    p = params
    q = qqq.set_index("ts")
    i = ief.set_index("ts").reindex(q.index)
    qc = q["close_ffill"].to_numpy(float)
    qv = q["vwap_s"].to_numpy(float)
    qa = q["atr5"].to_numpy(float)
    with np.errstate(invalid="ignore"):
        qok = qc >= qv - p.r01_qqq_atr_mult * qa
        dec = 1.0 - i["close_ffill"].to_numpy(float) / i["sess_open"].to_numpy(float)
        iok = dec <= p.r01_ief_max_decline + 1e-12
    out = pd.DataFrame({"qqq_close": qc, "qqq_vwap": qv, "qqq_atr5": qa, "qqq_ok": qok,
                        "ief_decline": dec, "ief_ok": iok, "r01_ok": qok & iok}, index=q.index)
    out.index.name = "ts"
    return out
