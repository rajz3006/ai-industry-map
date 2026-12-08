"""Per symbol, per session D: daily context known before D's open (data through D-1 only).

Conventions (row i = daily bar i; session D = row j):
  * Every "row" series (ATR, SMAs, ...) at i uses bars <= i. The value for session j is the row value at j-1.
  * Pools of session j: confirmed 3-bar pivots p with j-20 <= p <= j-4 (p+3 <= j-1 -> confirmed by D-1's close),
    equal lows within equal_low_atr x ATR_14D[j-1] merged (chain on sorted lows) into one level = cluster min;
    a cluster is unbreached if no low after its earliest pivot through j-1 is < level (else drop its earliest
    pivot and retry). Plus SMA200[j-1] if rising (SMA200[j-1] > SMA200[j-6]). Only levels < Close[j-1] count.
  * Daily sweep on day d uses the pools of session d and ATR_14D[d-1]: depth = level - Low[d] in
    [0.15, 0.75] x ATR; Track 2 also needs Close[d] > level. If several pools qualify, the highest is taken.
  * Daily displacement on day x (5 conditions): range >= 1.5 ATR, close loc >= 0.75, vol >= 1.5 SMA20(vol),
    close > open (ATR/vol SMA through x-1 if ddisp_prior_stats), and close > swept pool where the sweep
    (depth band, any close) happened on x or x-1.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .params import CACHE, Params

EPS = 1e-9


# ------------------------------------------------------------------ helpers
def wilder_atr(high, low, close, n: int) -> np.ndarray:
    """Wilder ATR through each row (inclusive). Seed = mean of the first n TRs. NaN before."""
    h, l, c = (np.asarray(x, float) for x in (high, low, close))
    pc = np.r_[np.nan, c[:-1]]
    tr = np.fmax(h - l, np.fmax(np.abs(h - pc), np.abs(l - pc)))
    tr[0] = h[0] - l[0]
    out = np.full(len(tr), np.nan)
    if len(tr) < n:
        return out
    a = tr[:n].mean()
    out[n - 1] = a
    for i in range(n, len(tr)):
        a = a + (tr[i] - a) / n
        out[i] = a
    return out


def pivot_lows(low: np.ndarray, k: int) -> np.ndarray:
    """bool[p]: Low[p] < min(Low[p-k..p-1]) and Low[p] < min(Low[p+1..p+k]). Uses k bars after p, so the
    flag at p is only *usable* from row p+k on (callers enforce this)."""
    n = len(low)
    out = np.zeros(n, bool)
    for p in range(k, n - k):
        lp = low[p]
        if lp < low[p - k:p].min() and lp < low[p + 1:p + k + 1].min():
            out[p] = True
    return out


def _swing_levels(j, low, piv_idx, atr_prev, p: Params):
    """Unbreached merged swing-low levels for session j (data through j-1). Returns list of floats desc."""
    lo_p, hi_p = j - p.pool_win_max, j - p.pool_win_min
    cand = [q for q in piv_idx if lo_p <= q <= hi_p and q + p.pivot_k <= j - 1]
    if not cand:
        return []
    thr = p.equal_low_atr * atr_prev if np.isfinite(atr_prev) else 0.0
    cand.sort(key=lambda q: low[q])
    clusters, cur = [], [cand[0]]
    for q in cand[1:]:
        if low[q] - low[cur[-1]] <= thr + EPS:
            cur.append(q)
        else:
            clusters.append(cur); cur = [q]
    clusters.append(cur)
    levels = []
    for cl in clusters:
        members = sorted(cl)                       # by time
        while members:
            level = min(low[q] for q in members)
            first = members[0]
            seg = low[first + 1:j]                 # after the earliest pivot through j-1
            if seg.size == 0 or seg.min() >= level - EPS * max(1.0, abs(level)):
                levels.append(level)
                break
            members = members[1:]
    return sorted(levels, reverse=True)


# ------------------------------------------------------------------ main builder
def build_daily_ctx(daily: pd.DataFrame, params: Params = Params()) -> pd.DataFrame:
    """Input: load_daily() frame (index date). Output: index = session date D (same sessions). All values use
    bars <= D-1. Columns:
      n_hist, history_ok, atr_d (ATR_14D Wilder), sma50, sma200, rising200, vol_sma20_d,
      pdo, pdh, pdl, pdc (prior-day open/high/low/close),
      swing_levels (list of unbreached merged swing-low levels, desc), pool_levels (swing + rising SMA200, < pdc, desc),
      daily_pool (Track 1 pool = highest pool level, NaN if none), daily_pool_src ('swing' | 'sma200' | ''),
      ddisp_prev (D-1 was a 5-condition displacement day), dsweep_prev (D-1 swept a pool 0.15-0.75 ATR, closed above),
      dsweep_level_prev, dsweep_depth_atr_prev,
      t2_ok, t2_pool, t2_sweep_date, t2_age (1..3), t2_depth_atr,
      t3_ok, t3_pool, t3_disp_date, t3_disp_age (1..2), t3_sweep_date, t3_depth_atr,
      t3_disp_open, t3_disp_high, t3_disp_low, t3_disp_close,
      t1_ok, resistance (Nearest Daily Macro Resistance, NaN if none above pdc),
      gap_up_max (pdc + 0.5 x (resistance - pdc); NaN -> no filter), runner_high (max High t-20..t-1),
      track (3/2/1/0 by L-02 priority among params.tracks), track_reason."""
    p = params
    d = daily.sort_index()
    idx = d.index
    o, h, l, c, v = (d[k].to_numpy(float) for k in ("open", "high", "low", "close", "volume"))
    n = len(d)

    atr = wilder_atr(h, l, c, p.atr_daily_n)
    sma50 = pd.Series(c).rolling(p.sma_mid_n, min_periods=p.sma_mid_n).mean().to_numpy()
    sma200 = pd.Series(c).rolling(p.sma_long_n, min_periods=p.sma_long_n).mean().to_numpy()
    rising = np.zeros(n, bool)
    rising[p.rising_lag:] = sma200[p.rising_lag:] > sma200[:-p.rising_lag]   # NaN compare -> False
    sma200_lag_ok = np.zeros(n, bool)
    sma200_lag_ok[p.rising_lag:] = np.isfinite(sma200[:-p.rising_lag])
    vol20 = pd.Series(v).rolling(p.vol_sma_daily_n, min_periods=p.vol_sma_daily_n).mean().to_numpy()
    hi_res = pd.Series(h).rolling(p.resistance_high_n, min_periods=1).max().to_numpy()
    hi_run = pd.Series(h).rolling(p.runner_window, min_periods=1).max().to_numpy()

    def prev(a, j):
        return a[j - 1] if j >= 1 else np.nan

    piv = pivot_lows(l, p.pivot_k)
    piv_idx = list(np.flatnonzero(piv))

    # pools per session j
    swing = [[] for _ in range(n)]
    pools = [[] for _ in range(n)]           # list of (level, src)
    for j in range(1, n):
        sw = _swing_levels(j, l, piv_idx, atr[j - 1], p)
        swing[j] = sw
        pl = [(x, "swing") for x in sw if x < c[j - 1]]
        if p.use_sma200_pool and rising[j - 1] and np.isfinite(sma200[j - 1]) and sma200[j - 1] < c[j - 1]:
            pl.append((sma200[j - 1], "sma200"))
        pl.sort(key=lambda t: -t[0])
        pools[j] = pl

    # daily sweep facts per day d (pools of session d, ATR through d-1)
    sw_any_lvl = np.full(n, np.nan); sw_any_dep = np.full(n, np.nan)   # band, any close (Track 3)
    sw_t2_lvl = np.full(n, np.nan); sw_t2_dep = np.full(n, np.nan)     # band + close above (Track 2)
    for dd in range(1, n):
        a = atr[dd - 1]
        if not np.isfinite(a) or a <= 0:
            continue
        for lvl, _src in pools[dd]:          # desc -> first hit = highest
            dep = (lvl - l[dd]) / a
            band = p.dsweep_min_atr - EPS <= dep <= p.dsweep_max_atr + EPS
            if np.isnan(sw_any_lvl[dd]) and (band if p.t3_sweep_band else dep > 0):
                sw_any_lvl[dd], sw_any_dep[dd] = lvl, dep
            if np.isnan(sw_t2_lvl[dd]) and band and c[dd] > lvl:
                sw_t2_lvl[dd], sw_t2_dep[dd] = lvl, dep

    # daily displacement (conditions 1,2,3,5) + condition 4 vs swept pool on x or x-1
    rng = h - l
    with np.errstate(invalid="ignore", divide="ignore"):
        cloc = np.where(rng > 0, (c - l) / rng, np.nan)
    atr_ref = np.r_[np.nan, atr[:-1]] if p.ddisp_prior_stats else atr
    vol_ref = np.r_[np.nan, vol20[:-1]] if p.ddisp_prior_stats else vol20
    with np.errstate(invalid="ignore"):
        basic = ((rng >= p.ddisp_range_atr * atr_ref) & (cloc >= p.ddisp_close_loc)
                 & (v >= p.ddisp_vol_mult * vol_ref) & (c > o))
    ddisp = np.zeros(n, bool)
    dd_pool = np.full(n, np.nan); dd_sweep = np.full(n, -1, int); dd_dep = np.full(n, np.nan)
    for x in np.flatnonzero(basic):
        for lag in range(0, p.t3_sweep_lag_max + 1):
            s = x - lag
            if s < 1:
                break
            # sweep on s of any pool of session s with close[x] above it (highest qualifying)
            a = atr[s - 1]
            if not np.isfinite(a) or a <= 0:
                continue
            for lvl, _src in pools[s]:
                dep = (lvl - l[s]) / a
                ok = (p.dsweep_min_atr - EPS <= dep <= p.dsweep_max_atr + EPS) if p.t3_sweep_band else dep > 0
                if ok and c[x] > lvl:
                    ddisp[x] = True; dd_pool[x] = lvl; dd_sweep[x] = s; dd_dep[x] = dep
                    break
            if ddisp[x]:
                break
    t2_day = ~np.isnan(sw_t2_lvl) & ~ddisp

    rows = []
    for j in range(n):
        r = {"n_hist": j}
        r["atr_d"] = prev(atr, j); r["sma50"] = prev(sma50, j); r["sma200"] = prev(sma200, j)
        r["rising200"] = bool(rising[j - 1]) if j >= 1 else False
        r["vol_sma20_d"] = prev(vol20, j)
        r["pdo"], r["pdh"], r["pdl"], r["pdc"] = prev(o, j), prev(h, j), prev(l, j), prev(c, j)
        hok = (j >= p.min_history_sessions and np.isfinite(r["atr_d"]) and np.isfinite(r["vol_sma20_d"]))
        if p.require_sma200:
            hok = hok and j >= 1 and bool(sma200_lag_ok[j - 1])
        r["history_ok"] = bool(hok)
        r["swing_levels"] = swing[j]
        r["pool_levels"] = [x for x, _ in pools[j]]
        if pools[j]:
            r["daily_pool"], r["daily_pool_src"] = pools[j][0]
        else:
            r["daily_pool"], r["daily_pool_src"] = np.nan, ""
        r["ddisp_prev"] = bool(ddisp[j - 1]) if j >= 1 else False
        r["dsweep_prev"] = bool(not np.isnan(sw_t2_lvl[j - 1])) if j >= 1 else False
        r["dsweep_level_prev"] = sw_t2_lvl[j - 1] if j >= 1 else np.nan
        r["dsweep_depth_atr_prev"] = sw_t2_dep[j - 1] if j >= 1 else np.nan
        # Track 2: most recent qualifying sweep day in j-1..j-3
        r.update(t2_ok=False, t2_pool=np.nan, t2_sweep_date=pd.NaT, t2_age=0, t2_depth_atr=np.nan)
        for age in range(1, p.t2_max_age + 1):
            s = j - age
            if s >= 1 and t2_day[s]:
                r.update(t2_ok=True, t2_pool=sw_t2_lvl[s], t2_sweep_date=idx[s], t2_age=age, t2_depth_atr=sw_t2_dep[s])
                break
        # Track 3: most recent displacement day in j-1..j-2
        r.update(t3_ok=False, t3_pool=np.nan, t3_disp_date=pd.NaT, t3_disp_age=0, t3_sweep_date=pd.NaT,
                 t3_depth_atr=np.nan, t3_disp_open=np.nan, t3_disp_high=np.nan, t3_disp_low=np.nan,
                 t3_disp_close=np.nan)
        for age in range(1, p.t3_max_age + 1):
            x = j - age
            if x >= 1 and ddisp[x]:
                r.update(t3_ok=True, t3_pool=dd_pool[x], t3_disp_date=idx[x], t3_disp_age=age,
                         t3_sweep_date=idx[dd_sweep[x]], t3_depth_atr=dd_dep[x], t3_disp_open=o[x],
                         t3_disp_high=h[x], t3_disp_low=l[x], t3_disp_close=c[x])
                break
        r["t1_ok"] = bool(np.isfinite(r["daily_pool"]))
        # Nearest Daily Macro Resistance + runner window high
        if j >= 1:
            pdc = c[j - 1]
            cands = [x for x in (hi_res[j - 1], sma50[j - 1], sma200[j - 1]) if np.isfinite(x) and x > pdc]
            res = min(cands) if cands else np.nan
            r["resistance"] = res
            r["gap_up_max"] = pdc + p.gap_filter_frac * (res - pdc) if np.isfinite(res) else np.nan
            r["runner_high"] = hi_run[j - 1]
        else:
            r["resistance"] = r["gap_up_max"] = r["runner_high"] = np.nan
        rows.append(r)

    ctx = pd.DataFrame(rows, index=idx)
    ctx.index.name = "date"
    for k in ("t2_sweep_date", "t3_disp_date", "t3_sweep_date"):
        ctx[k] = pd.to_datetime(ctx[k]).astype("datetime64[ns]")
    return assign_tracks(ctx, p)


def assign_tracks(ctx: pd.DataFrame, params: Params = Params()) -> pd.DataFrame:
    """Add/overwrite `track` (int 3/2/1, 0 = none) and `track_reason` with L-02 priority 3 > 2 > 1.
    route_enabled_only=True: only tracks in params.tracks are considered (Track-1-only run routes every symbol
    with a pool to Track 1). False: route over all tracks, then drop the symbol if its track is disabled."""
    p = params
    cand = (3, 2, 1) if not p.route_enabled_only else tuple(t for t in (3, 2, 1) if t in p.tracks)
    ok = {3: ctx["t3_ok"].to_numpy(bool), 2: ctx["t2_ok"].to_numpy(bool), 1: ctx["t1_ok"].to_numpy(bool)}
    hist = ctx["history_ok"].to_numpy(bool)
    track = np.zeros(len(ctx), int)
    for t in reversed(cand):                     # later assignment = higher priority
        track = np.where(ok[t], t, track)
    track = np.where(hist, track, 0)
    if not p.route_enabled_only:
        track = np.where(np.isin(track, list(p.tracks)), track, 0)
    reason = np.full(len(ctx), "", dtype=object)
    reason[track == 3] = "t3: displacement D-" + ctx["t3_disp_age"].astype(str).to_numpy()[track == 3]
    reason[track == 2] = "t2: daily sweep D-" + ctx["t2_age"].astype(str).to_numpy()[track == 2]
    reason[track == 1] = "t1: pool " + ctx["daily_pool_src"].astype(str).to_numpy()[track == 1]
    none = track == 0
    reason[none & ~hist] = "none: missing history"
    reason[none & hist] = "none: no pool / no eligible track"
    out = ctx.copy()
    out["track"] = track
    out["track_reason"] = reason.astype(str)
    return out


def get_daily_ctx(symbol: str, params: Params = Params(), use_cache: bool = True) -> pd.DataFrame:
    """Cached build_daily_ctx(load_daily(symbol)) in cache/features/{feature_hash}/{symbol}_ctx.parquet;
    track/track_reason re-assigned for params.tracks after loading."""
    from .data import load_daily
    path = CACHE / "features" / params.feature_hash() / f"{symbol}_ctx.parquet"
    if use_cache and path.exists():
        ctx = pd.read_parquet(path)
        for k in ("swing_levels", "pool_levels"):
            ctx[k] = ctx[k].map(lambda a: [float(x) for x in a] if a is not None else [])
        return assign_tracks(ctx, params)
    ctx = build_daily_ctx(load_daily(symbol, params), params)
    if use_cache:
        path.parent.mkdir(parents=True, exist_ok=True)
        ctx.to_parquet(path)
    return ctx
