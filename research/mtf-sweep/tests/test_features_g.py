"""Agent G tests: params, data, daily_ctx, intraday, gates. Run: .venv/bin/python -m pytest tests -q"""
from __future__ import annotations

import dataclasses
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from engine import daily_ctx as dctx  # noqa: E402
from engine import intraday as intr  # noqa: E402
from engine.data import load_daily, load_m5, load_ref, price_factor  # noqa: E402
from engine.gates import blackout_mask, c01_blocks, cooldown_mask, session_gates  # noqa: E402
from engine.params import Params  # noqa: E402

P = Params()


# ------------------------------------------------------------------ synthetic builders
def daily_frame(n=60, low=100.0, high=102.0, close=101.0, vol=1e6, start="2020-01-01"):
    idx = pd.bdate_range(start, periods=n, name="date")
    return pd.DataFrame({"open": close, "high": high, "low": low, "close": close, "volume": vol}, index=idx)


def setbar(d, i, **kw):
    for k, v in kw.items():
        d.iloc[i, d.columns.get_loc(k)] = v


def ctx_of(d, **pkw):
    return dctx.build_daily_ctx(d, dataclasses.replace(P, **pkw))


def m5_frame(n_sessions=3, bars=78, start="2021-03-01", o=100.0, rng=1.0, vol=1000.0):
    days = pd.bdate_range(start, periods=n_sessions)
    rows = []
    for d in days:
        for b in range(bars):
            ts = pd.Timestamp(d).tz_localize("America/New_York") + pd.Timedelta(hours=9, minutes=30 + 5 * b)
            rows.append({"ts": ts, "session": pd.Timestamp(d), "bar_idx": b, "has_trade": True,
                         "open": o, "high": o + rng / 2, "low": o - rng / 2, "close": o, "volume": vol,
                         "vwap": o})
    df = pd.DataFrame(rows)
    df["close_ffill"] = df["close"]
    return df


def refresh_ffill(df):
    df["close_ffill"] = df["close"].where(df["has_trade"]).ffill()
    return df


# ------------------------------------------------------------------ params
def test_params_defaults_and_hash():
    assert P.sweep_min_atr5 == 0.15 and P.sweep_max_atr5 == 0.60 and P.disp_body_atr5 == 1.40
    assert P.max_stop_pct == 0.008 and P.time_stop_bars == 15 and P.risk_green == 0.002
    h = P.feature_hash()
    assert dataclasses.replace(P, use_vix=False).feature_hash() == h          # gate toggle: same features
    assert dataclasses.replace(P, atr5_n=10).feature_hash() != h


def test_breadth_threshold_exact_integer():
    assert int(P.breadth_threshold(21)) == 13          # float 13/21*21 would ceil to 14
    assert int(P.breadth_threshold(20)) == 13
    assert int(P.breadth_threshold(10)) == 7


# ------------------------------------------------------------------ data
def test_price_factor_split_part():
    f = price_factor("NVDA")
    d = load_daily("NVDA")
    split_part = f * d["div_factor"]
    assert split_part.loc["2016"].between(39.99, 40.01).all()
    assert split_part.loc["2026"].between(0.999, 1.001).all()
    assert abs(f.loc["2026-12-07"] - 1.0) < 1e-6
    fa = price_factor("AVGO") * load_daily("AVGO")["div_factor"]
    assert fa.loc["2016"].between(9.99, 10.01).all()
    m = load_m5("NVDA", start="2016-03-01", end="2016-03-01")
    r = m[m.has_trade]
    np.testing.assert_allclose(r.close * r.price_factor, r.close_raw, rtol=1e-9)


def test_div_adjust_same_factor_daily_and_m5():
    d = load_daily("MSFT", start="2016-03-01", end="2016-03-01")
    m = load_m5("MSFT", start="2016-03-01", end="2016-03-01")
    assert d["div_factor"].iloc[0] < 1.0
    assert np.allclose(m["div_factor"], d["div_factor"].iloc[0])
    assert np.allclose(m["volume"].sum(), load_m5("MSFT", dataclasses.replace(P, div_adjust=False),
                                                  start="2016-03-01", end="2016-03-01")["volume"].sum())


# ------------------------------------------------------------------ daily: swing lows
def test_swing_confirmation_timing_and_window():
    d = daily_frame(80)
    setbar(d, 30, low=95.0)
    c = ctx_of(d)
    has = c["swing_levels"].map(lambda xs: any(abs(x - 95.0) < 1e-9 for x in xs))
    assert not has.iloc[33]                          # p+3 = 33 closes during session 33 -> not yet known
    assert has.iloc[34]                              # usable from session p+4 (pivot at T-4)
    assert has.iloc[50] and not has.iloc[51]         # window ends at T-20
    assert c["daily_pool"].iloc[34] == pytest.approx(95.0)
    # no lookahead: changing bar 33 (needed for confirmation) must not change session <= 33 ctx
    d2 = d.copy(); setbar(d2, 33, low=94.0)
    c2 = ctx_of(d2)
    assert c2["swing_levels"].iloc[:34].tolist() == c["swing_levels"].iloc[:34].tolist()
    assert not c2["swing_levels"].iloc[34]           # 33 is lower -> 30 is no longer a pivot (and is breached)


def test_equal_low_merge():
    d = daily_frame(80)
    setbar(d, 30, low=95.0); setbar(d, 35, low=95.3)
    c = ctx_of(d)
    assert c["swing_levels"].iloc[40] == [pytest.approx(95.0)]          # merged (0.3 < 0.2 x ATR ~ 2.3)
    d2 = daily_frame(80); setbar(d2, 30, low=95.0); setbar(d2, 35, low=96.0)
    assert len(ctx_of(d2)["swing_levels"].iloc[40]) == 2               # 1.0 apart -> two levels
    # undercut double bottom: second pivot slightly lower -> one pool at the lower low
    d3 = daily_frame(80); setbar(d3, 30, low=95.3); setbar(d3, 35, low=95.0)
    assert ctx_of(d3)["swing_levels"].iloc[40] == [pytest.approx(95.0)]
    assert ctx_of(d3, equal_low_atr=0.0)["swing_levels"].iloc[40] == [pytest.approx(95.0)]  # 95.3 breached


def test_unbreached():
    d = daily_frame(80)
    setbar(d, 30, low=95.0); setbar(d, 36, low=94.0)
    c = ctx_of(d)
    lv = c["swing_levels"].iloc[41]
    assert any(abs(x - 94.0) < 1e-9 for x in lv) and not any(abs(x - 95.0) < 1e-9 for x in lv)
    assert any(abs(x - 95.0) < 1e-9 for x in c["swing_levels"].iloc[35])   # before the breach day


def test_rising200():
    n = 40
    d = daily_frame(n)
    closes = np.r_[np.linspace(100, 110, 25), np.linspace(110, 100, 15)]
    d["close"] = closes; d["open"] = closes; d["high"] = closes + 1; d["low"] = closes - 1
    c = ctx_of(d, sma_long_n=5, rising_lag=2)
    sma = pd.Series(closes).rolling(5).mean().to_numpy()
    for j in range(8, n):
        assert c["rising200"].iloc[j] == bool(sma[j - 1] > sma[j - 3])
        assert c["sma200"].iloc[j] == pytest.approx(sma[j - 1])


# ------------------------------------------------------------------ daily: displacement / tracks
def disp_case(**override):
    d = daily_frame(80)
    setbar(d, 30, low=95.0)                           # pool 95, known from session 34
    x = 50
    bar = dict(open=99.0, low=94.5, high=101.0, close=100.8, volume=2e6)
    bar.update(override)
    setbar(d, x, **bar)
    return d, x


def test_displacement_all_five_conditions():
    d, x = disp_case()
    c = ctx_of(d)
    assert c["ddisp_prev"].iloc[x + 1]
    assert c["t3_ok"].iloc[x + 1] and c["t3_disp_age"].iloc[x + 1] == 1
    assert c["t3_ok"].iloc[x + 2] and c["t3_disp_age"].iloc[x + 2] == 2
    assert not c["t3_ok"].iloc[x + 3]
    assert c["t3_pool"].iloc[x + 1] == pytest.approx(95.0)
    assert c["t3_disp_low"].iloc[x + 1] == 94.5
    assert not c["t3_ok"].iloc[x]                     # not known before the candle closes


@pytest.mark.parametrize("override,why", [
    (dict(high=97.0, close=96.9, open=95.5), "range < 1.5 ATR"),
    (dict(close=98.0), "close loc < 0.75"),
    (dict(volume=1.2e6), "volume < 1.5x SMA20"),
    (dict(open=100.9), "close <= open"),
    (dict(low=94.9, close=94.95, high=94.97, open=94.9), "close not above pool"),
])
def test_displacement_each_condition_fails(override, why):
    d, x = disp_case(**override)
    c = ctx_of(d)
    assert not c["ddisp_prev"].iloc[x + 1], why


def test_track2_window_and_depth_band():
    d, x = disp_case(volume=1.0e6)                    # sweep + close above, no displacement
    c = ctx_of(d)
    assert c["dsweep_prev"].iloc[x + 1]
    for age in (1, 2, 3):
        assert c["t2_ok"].iloc[x + age] and c["t2_age"].iloc[x + age] == age
    assert not c["t2_ok"].iloc[x + 4]
    assert c["t2_depth_atr"].iloc[x + 1] == pytest.approx(0.5 / c["atr_d"].iloc[x], rel=1e-9)
    # too deep (> 0.75 ATR) -> no Track 2
    d2, _ = disp_case(volume=1.0e6, low=92.0)
    assert not ctx_of(d2)["t2_ok"].iloc[x + 1]
    # too shallow (< 0.15 ATR)
    d3, _ = disp_case(volume=1.0e6, low=94.9)
    assert not ctx_of(d3)["t2_ok"].iloc[x + 1]
    # closes below the pool -> no Track 2
    d4, _ = disp_case(volume=1.0e6, close=94.8, open=96)
    assert not ctx_of(d4)["t2_ok"].iloc[x + 1]


def test_track3_sweep_day_before():
    d = daily_frame(80)
    setbar(d, 30, low=95.0)
    setbar(d, 49, low=94.5, close=95.5, open=96.0, high=97)       # sweep day (also a Track 2 day)
    setbar(d, 50, open=96.0, low=95.8, high=101.0, close=100.9, volume=2e6)
    c = ctx_of(d)
    assert c["t3_ok"].iloc[51] and c["t3_sweep_date"].iloc[51] == d.index[49]
    c2 = dctx.assign_tracks(c.assign(history_ok=True))
    assert c2["track"].iloc[51] == 3               # 3 beats 2
    assert c2["track"].iloc[50] == 2               # day after the sweep only


def test_track_priority_and_enabled_tracks():
    ctx = pd.DataFrame({"t3_ok": [1, 0, 0, 0, 1], "t2_ok": [1, 1, 0, 0, 0], "t1_ok": [1, 1, 1, 0, 1],
                        "history_ok": [1, 1, 1, 1, 0], "t3_disp_age": 1, "t2_age": 1,
                        "daily_pool_src": "swing"}).astype({"t3_ok": bool, "t2_ok": bool, "t1_ok": bool,
                                                            "history_ok": bool})
    t = dctx.assign_tracks(ctx, P)["track"].tolist()
    assert t == [3, 2, 1, 0, 0]
    t1only = dctx.assign_tracks(ctx, dataclasses.replace(P, tracks=frozenset({1})))["track"].tolist()
    assert t1only == [1, 1, 1, 0, 0]
    strict = dctx.assign_tracks(ctx, dataclasses.replace(P, tracks=frozenset({1}), route_enabled_only=False))
    assert strict["track"].tolist() == [0, 0, 1, 0, 0]


def test_resistance_and_runner_bruteforce():
    rng = np.random.default_rng(1)
    n = 300
    cl = 100 + np.cumsum(rng.normal(0, 1, n))
    d = daily_frame(n)
    d["close"] = cl; d["open"] = cl + rng.normal(0, .3, n)
    d["high"] = np.maximum(d.open, cl) + rng.uniform(0, 1, n); d["low"] = np.minimum(d.open, cl) - rng.uniform(0, 1, n)
    c = ctx_of(d)
    H, C = d["high"].to_numpy(), d["close"].to_numpy()
    for j in range(210, n):
        hi20 = H[j - 20:j].max()
        s50 = C[j - 50:j].mean(); s200 = C[j - 200:j].mean()
        cand = [v for v in (hi20, s50, s200) if v > C[j - 1]]
        exp = min(cand) if cand else np.nan
        assert c["runner_high"].iloc[j] == pytest.approx(hi20)
        if np.isnan(exp):
            assert np.isnan(c["resistance"].iloc[j])
        else:
            assert c["resistance"].iloc[j] == pytest.approx(exp)
            assert c["gap_up_max"].iloc[j] == pytest.approx(C[j - 1] + 0.5 * (exp - C[j - 1]))


def test_gap_filter_session_table():
    b = intr.bar_features(m5_frame(3), P)
    days = pd.DatetimeIndex(sorted(b["session"].unique()), name="date")
    ctx = pd.DataFrame({"pdc": [99.0, 98.0, 100.0], "gap_up_max": [99.5, np.nan, 101.0], "track": [3, 3, 1]},
                       index=days)
    st = intr.session_table(b, ctx, P)          # open = 100 every day
    assert st["gap_block"].tolist() == [True, False, False]   # 100 > 99.5; no resistance -> no filter; 100 < 101
    assert st["gap_block_applies"].tolist() == [True, False, False]
    assert st["gap_pct"].iloc[0] == pytest.approx(100 / 99 - 1)
    assert st["big_gap"].iloc[0] and not st["big_gap"].iloc[2]


# ------------------------------------------------------------------ intraday
def test_atr5_skips_0930_and_is_prior_bar():
    df = m5_frame(3)
    o = df["bar_idx"] == 0
    df.loc[o, "high"] = 110.0; df.loc[o, "low"] = 90.0      # opening bars: TR 20, must be ignored
    b = intr.bar_features(df, P)
    late = b.iloc[78 + 20:]
    assert np.allclose(late["atr5"], 1.0)                   # opening bars never enter ATR
    # 09:30 TR also not via the next bar's prev close: 09:35 bar prev close = 09:30 close (100) -> TR 1
    df2 = m5_frame(3)
    k = 78 + 40
    df2.loc[k, "high"] = 105.0
    b2 = intr.bar_features(df2, P)
    assert b2["atr5"].iloc[k] == pytest.approx(1.0)         # bar k's own TR not used at bar k
    assert b2["atr5"].iloc[k + 1] > 1.0


def test_vol_sma20_prior_bars_and_vwap_orl():
    df = m5_frame(2)
    df["volume"] = np.arange(len(df), dtype=float) + 1
    df.loc[df.index[:78], "vwap"] = 100.0
    b = intr.bar_features(df, P)
    t = 100
    assert b["vol_sma20"].iloc[t] == pytest.approx(df["volume"].iloc[t - 20:t].mean())
    assert np.isnan(b["vol_sma20"].iloc[19]) and np.isfinite(b["vol_sma20"].iloc[20])
    # ORL: from bars 0..2 only, NaN on them
    df = m5_frame(1)
    df.loc[1, "low"] = 97.0; df.loc[5, "low"] = 90.0
    b = intr.bar_features(df, P)
    assert b["orl"].iloc[:3].isna().all() and (b["orl"].iloc[3:] == 97.0).all()
    # VWAP cumulative, has_trade False bars ignored
    df = m5_frame(1)
    df.loc[0, ["vwap", "volume"]] = [100.0, 100.0]; df.loc[1, ["vwap", "volume"]] = [103.0, 200.0]
    df.loc[2, "has_trade"] = False; df.loc[2, ["vwap", "volume"]] = [np.nan, 0.0]
    b = intr.bar_features(df, P)
    assert b["vwap_s"].iloc[1] == pytest.approx((100 * 100 + 103 * 200) / 300)
    assert b["vwap_s"].iloc[2] == pytest.approx(b["vwap_s"].iloc[1])


def test_vwap_resets_each_session():
    df = m5_frame(2)
    df.loc[df.index[78:], "vwap"] = 200.0
    b = intr.bar_features(df, P)
    assert b["vwap_s"].iloc[78] == pytest.approx(200.0)


def test_entry_window_bars():
    b = intr.bar_features(m5_frame(1), P)
    w = b.loc[b["in_entry_window"], "ts"]
    assert w.iloc[0].strftime("%H:%M") == "09:40" and w.iloc[-1].strftime("%H:%M") == "15:10"


def test_breadth_missing_bars_and_arm():
    p3 = dataclasses.replace(P, breadth_num=2, breadth_den=3)
    a = m5_frame(2, bars=4); a["close"] = a["open"] + np.arange(len(a)) * 0.1   # always up
    bb = a.copy(); bb.loc[2, "has_trade"] = False; bb.loc[2, "close"] = np.nan  # missing bar
    bb["close"] = bb["close"].where(bb["has_trade"]); bb["close"] = np.where(bb.has_trade, a["close"], np.nan)
    arm = a.iloc[4:].reset_index(drop=True)          # listed only from session 2
    feats = {s: intr.bar_features(refresh_ffill(x), p3) for s, x in (("A", a), ("B", bb), ("ARM", arm))}
    out = intr.basket_breadth(feats, p3)
    assert out["active_count"].tolist() == [2, 2, 2, 2, 3, 3, 3, 3]
    assert out["threshold"].tolist() == [2] * 8                 # ceil(2/3*2)=2, ceil(2/3*3)=2
    assert out["up_count"].iloc[2] == 1 and not out["breadth_ok"].iloc[2]   # B missing -> not up
    assert out["up_count"].iloc[3] == 2                         # B back: close > last traded close
    assert out["breadth_ok"].iloc[5]


def test_r01_guard():
    ts = pd.date_range("2022-01-03 09:30", periods=4, freq="5min", tz="America/New_York")
    q = pd.DataFrame({"ts": ts, "close_ffill": [100, 98.6, 98.4, 99], "vwap_s": 100.0, "atr5": 1.0})
    i = pd.DataFrame({"ts": ts, "close_ffill": [100, 99.56, 99.54, 99.6], "sess_open": 100.0})
    r = intr.r01_guard(q, i, P)
    assert r["qqq_ok"].tolist() == [True, True, False, True]    # >= 100 - 1.5
    assert r["ief_ok"].tolist() == [True, True, False, True]    # decline <= 0.45 %
    assert r["r01_ok"].tolist() == [True, True, False, True]


# ------------------------------------------------------------------ gates
def test_gates_m01_m02_m03():
    g = session_gates(P)
    assert set(g["regime"]) == {"green", "yellow", "red"}
    red = g[g.regime == "red"].iloc[0]
    assert red["risk_A"] == 0 and red["risk_D"] == 0.001 and red["locked_buckets"] == "ABC"
    assert (session_gates(dataclasses.replace(P, use_vix=False))["regime"] == "green").all()
    assert g["m02_flag"].sum() == 37
    ts = pd.Series(pd.to_datetime(["2024-09-18 13:40", "2024-09-18 13:45", "2024-09-18 14:30",
                                   "2024-09-18 14:35", "2020-03-03 09:55", "2020-03-03 10:05",
                                   "2024-11-29 10:00"]).tz_localize("America/New_York"))
    assert blackout_mask(ts, g, P).tolist() == [False, True, True, False, False, True, True]
    d = g.index[g["m02_flag"]][0]
    t = pd.Series([pd.Timestamp(d).tz_localize("America/New_York") + pd.Timedelta(hours=h, minutes=m)
                   for h, m in ((10, 25), (10, 30))])
    assert cooldown_mask(t, "NVDA", g, P).tolist() == [True, False]
    assert cooldown_mask(t, "MSFT", g, P).tolist() == [False, False]


def test_c01_matches_ref_table():
    c = c01_blocks(P)
    ref = load_ref("catalyst_daily")
    m = c.merge(ref[["symbol", "date", "c01_block", "listed"]], on=["symbol", "date"], suffixes=("", "_ref"))
    m = m[m["listed"]]
    assert (m["c01_block"] == m["c01_block_ref"]).all()
    assert m["c01_block"].sum() > 1500


# ------------------------------------------------------------------ lookahead
@pytest.mark.parametrize("sym", ["MSFT", "NVDA"])
def test_no_lookahead_real_data(sym):
    d_full = load_daily(sym)
    c_full = dctx.build_daily_ctx(d_full, P)
    m_full = intr.bar_features(load_m5(sym), P)
    for D in ["2018-02-06", "2020-03-17", "2024-06-10", "2025-04-08"]:
        D = pd.Timestamp(D)
        c_cut = dctx.build_daily_ctx(d_full.loc[:D], P)
        a, b = c_full.loc[D], c_cut.loc[D]
        for k in c_full.columns:
            va, vb = a[k], b[k]
            if not isinstance(va, list) and pd.isna(va):
                assert pd.isna(vb), (D, k)
            else:
                assert va == vb, (D, k)
        m_cut = intr.bar_features(load_m5(sym, end=D), P)
        x = m_full[m_full.session == D].reset_index(drop=True)
        y = m_cut[m_cut.session == D].reset_index(drop=True)
        pd.testing.assert_frame_equal(x, y)
