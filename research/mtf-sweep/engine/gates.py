"""Session gates: M-01 (VIX term structure), M-02 (Asia + yen cooldown), M-03 (macro blackout, half-days),
and per symbol-session C-01 (earnings). All recomputed from store/ref raw columns with Params thresholds.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .data import calendar, load_ref
from .params import BUCKETS, Params, bucket_of

TZ = "America/New_York"


def _at(date: pd.Timestamp, hm: str) -> pd.Timestamp:
    hh, mm = hm.split(":")
    return pd.Timestamp(date).tz_localize(TZ) + pd.Timedelta(hours=int(hh), minutes=int(mm))


def m03_windows(params: Params = Params()) -> pd.DataFrame:
    """Blackout windows from m03_events.csv: date, event, t (tz ET), start, end ([T-15m, T+30m]).
    FOMC_UNSCHEDULED (not knowable in advance): [T, T+30m] if m03_unscheduled_post_only."""
    ev = load_ref("m03_events")
    rows = []
    for _, r in ev.iterrows():
        t = _at(r["date"], r["time_et"][:5])
        pre = 0 if (params.m03_unscheduled_post_only and "UNSCHEDULED" in r["event"]) else params.m03_pre_min
        rows.append({"date": r["date"], "event": r["event"], "t": t,
                     "start": t - pd.Timedelta(minutes=pre), "end": t + pd.Timedelta(minutes=params.m03_post_min)})
    return pd.DataFrame(rows)


def session_gates(params: Params = Params()) -> pd.DataFrame:
    """Index date (every session of the 5-min store calendar). Columns:
      vix_ratio (VIX/VIX3M at D-1 close), regime ('green'|'yellow'|'red'; all 'green' if not use_vix),
      risk_A..risk_D (target risk fraction; 0.0 = bucket locked), locked_buckets (e.g. 'ABC'),
      m02_flag, cooldown_buckets ('BC' or ''), cooldown_until (tz ET Timestamp or NaT),
      blackouts (list of (start, end) tz ET; empty if not use_m03), half_day, full_day_block (half-day and
      half_day_block), session_close (tz ET)."""
    p = params
    cal = calendar()
    g = pd.DataFrame(index=cal.index)
    m1 = load_ref("m01_vix_regime").set_index("date")
    g["vix_ratio"] = m1["ratio"].reindex(g.index)
    r = g["vix_ratio"].to_numpy(float)
    regime = np.where(r < p.vix_green_below, "green", np.where(r <= p.vix_yellow_max, "yellow", "red"))
    regime = np.where(np.isnan(r), "green", regime)          # no data -> no gate (none observed in store)
    if not p.use_vix:
        regime = np.full(len(g), "green")
    g["regime"] = regime
    for b in BUCKETS:
        risk = np.where(regime == "green", p.risk_green, p.risk_yellow)
        if b in p.red_locked_buckets:
            risk = np.where(regime == "red", 0.0, risk)
        else:
            risk = np.where(regime == "red", p.risk_red_d, risk)
        g[f"risk_{b}"] = risk
    g["locked_buckets"] = np.where(regime == "red", "".join(p.red_locked_buckets), "")

    m2 = load_ref("m02_asia_fx").set_index("date").reindex(g.index)
    n225, ks11, fx = (m2[k].to_numpy(float) for k in ("n225_ret", "ks11_ret", "usdjpy_ret"))
    with np.errstate(invalid="ignore"):
        asia = (n225 < p.m02_asia_drop) | (ks11 < p.m02_asia_drop)      # NaN legs compare False
        flag = asia & (fx < p.m02_usdjpy_drop)
    if not p.use_m02:
        flag = np.zeros(len(g), bool)
    g["m02_flag"] = flag
    g["cooldown_buckets"] = np.where(flag, "".join(p.m02_buckets), "")
    g["cooldown_until"] = [(_at(d, p.m02_cooldown_until) if f else pd.NaT) for d, f in zip(g.index, flag)]
    g["cooldown_until"] = pd.to_datetime(g["cooldown_until"]).dt.tz_convert(TZ) if flag.any() else \
        pd.Series(pd.NaT, index=g.index, dtype=f"datetime64[ns, {TZ}]")

    w = m03_windows(p)
    bl = {d: [] for d in g.index}
    if p.use_m03:
        for _, r_ in w.iterrows():
            if r_["date"] in bl:
                bl[r_["date"]].append((r_["start"], r_["end"]))
    g["blackouts"] = [bl[d] for d in g.index]
    g["half_day"] = cal["is_half_day"].to_numpy(bool)
    g["full_day_block"] = g["half_day"] & p.half_day_block
    g["session_close"] = cal["close_ts"]
    return g


def blackout_mask(bar_close_ts: pd.Series, gates: pd.DataFrame, params: Params = Params()) -> np.ndarray:
    """True where the bar close time falls inside an M-03 window [start, end] or the session is a full-day block."""
    ts = pd.DatetimeIndex(bar_close_ts)
    day = (ts - pd.Timedelta(minutes=1)).tz_localize(None).normalize()     # 16:00 close -> same day
    out = np.zeros(len(ts), bool)
    fdb = gates["full_day_block"].reindex(day).fillna(False).to_numpy(bool)
    out |= fdb
    if params.use_m03:
        for d, wins in gates["blackouts"].items():
            if not wins:
                continue
            m = day == d
            if not m.any():
                continue
            for s, e in wins:
                out[m] |= (ts[m] >= s) & (ts[m] <= e)
    return out


def cooldown_mask(bar_close_ts: pd.Series, symbol: str, gates: pd.DataFrame, params: Params = Params()) -> np.ndarray:
    """True where M-02 cooldown blocks this symbol's bucket at that bar close (close < cooldown_until)."""
    ts = pd.DatetimeIndex(bar_close_ts)
    if not params.use_m02 or bucket_of(symbol) not in params.m02_buckets:
        return np.zeros(len(ts), bool)
    day = (ts - pd.Timedelta(minutes=1)).tz_localize(None).normalize()
    until = gates["cooldown_until"].reindex(day)
    u = pd.DatetimeIndex(until)
    return np.asarray((~u.isna()) & (ts < u))


def c01_blocks(params: Params = Params(), symbols=None) -> pd.DataFrame:
    """Long table: symbol, date, c01_block (bool), release_ts (the blocking release, tz ET or NaT).
    Block interval: scheduled [R - 24h, R + 24h] (or [R - 24h, R] if not c01_before_and_after); unscheduled
    [R, R + 24h]. Session D blocked if the interval overlaps D's entry window [09:45, min(15:15, close)].
    Rows for every store session x symbol (ARM before listing included, never blocked)."""
    from .params import UNIVERSE
    p = params
    syms = list(symbols) if symbols is not None else list(UNIVERSE)
    cal = calendar()
    days = cal.index
    w0 = np.array([_at(d, p.entry_start) for d in days])
    w1 = np.array([min(_at(d, p.entry_end), cal.loc[d, "close_ts"]) for d in days])
    w0i = pd.DatetimeIndex(w0).asi8; w1i = pd.DatetimeIndex(w1).asi8
    e = load_ref("c01_earnings")
    hrs = pd.Timedelta(hours=p.c01_hours)
    out = []
    for s in syms:
        blk = np.zeros(len(days), bool)
        rel = np.full(len(days), np.datetime64("NaT", "ns"), dtype="datetime64[ns]")
        for _, r in e.loc[e["symbol"] == s].iterrows():
            R = r["release_ts_et"]
            if r["scheduled"]:
                a, b = R - hrs, (R + hrs if p.c01_before_and_after else R)
            else:
                a, b = R, R + hrs
            hit = (w0i <= pd.Timestamp(b).value) & (w1i >= pd.Timestamp(a).value)
            new = hit & ~blk
            rel[new] = pd.Timestamp(R).tz_convert("UTC").tz_localize(None).to_datetime64()
            blk |= hit
        if not p.use_c01:
            blk[:] = False
        out.append(pd.DataFrame({"symbol": s, "date": days, "c01_block": blk,
                                 "release_ts": pd.to_datetime(rel).tz_localize("UTC").tz_convert(TZ)}))
    return pd.concat(out, ignore_index=True)
