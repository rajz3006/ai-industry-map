"""Portfolio loop, gates, D-04, E-01, X-02 sizing, caps, correlation lock, X-05, exits (X-01/X-03/X-04), carry,
costs and the as-traded scale."""
import datetime as dt
from dataclasses import replace

import numpy as np
import pytest

from engine import costs
from engine.portfolio import BookState, d04_fail, run_session, size_shares, target_risk_pct
from engine.signals import Funnel
from h_synth import ATR, P, flat_from, make_day, make_sig, make_ss, set_bar


def run(day, sigs, p=P, book=None):
    fn = Funnel()
    book = book or BookState()
    closed = run_session(day, sigs, book, p, fn)
    return closed, book, fn


def rej(fn, track, rule):
    return fn.c[(track, "rej:" + rule)]


# ---------------------------------------------------------------- D-04
def test_d04_spread_proxy():
    ss = make_ss("AAPL", atr=0.2)                   # proxy 2 x 0.02 = 0.04 > 0.15 x 0.2 = 0.03
    assert d04_fail(make_sig(ss, 20, stop=99.7), ss, P) == "D-04.spread"
    ss = make_ss("AAPL", atr=0.3)                   # 0.04 <= 0.045
    assert d04_fail(make_sig(ss, 20, stop=99.7), ss, P) is None


def test_d04_spread_uses_as_traded_atr():
    ss = make_ss("AAPL", atr=0.2, f=2.0)            # ATR x f = 0.4 -> 0.06 >= 0.04
    assert d04_fail(make_sig(ss, 20, stop=99.7), ss, P) is None


def test_d04_vwap_headroom():
    ss = make_ss("AAPL")
    ss.vwap[:] = 100.2                              # entry 100 < VWAP; room 0.2 < 0.75 x 0.4
    assert d04_fail(make_sig(ss, 20, stop=99.6), ss, P) == "D-04.headroom"
    ss.vwap[:] = 100.3                              # room 0.3 = 0.75R
    assert d04_fail(make_sig(ss, 20, stop=99.6), ss, P) is None


def test_d04_stop_cap():
    ss = make_ss("AAPL")
    assert d04_fail(make_sig(ss, 20, stop=99.1), ss, P) == "D-04.stop_cap"   # 0.90%
    assert d04_fail(make_sig(ss, 20, stop=99.2), ss, P) is None              # 0.80%


# ---------------------------------------------------------------- X-02 sizing
def test_sizing_clip_to_30pct_and_actual_risk():
    sh, trisk, clipped = size_shares(100.0, 99.5, 0.002, 0.0, P)   # 0.20% risk at a 0.5% stop
    assert trisk == 200.0 and clipped and sh == 300                 # 400 sh -> 30% cap = 300 sh
    assert sh * (100.0 - 99.5) == 150.0                             # actual risk logged


def test_sizing_unclipped_floor():
    sh, trisk, clipped = size_shares(100.0, 99.3, 0.001, 0.0, P)    # $100 / 0.70 = 142.8
    assert sh == 142 and not clipped


def test_sizing_gross_cap():
    sh, _, clipped = size_shares(100.0, 99.5, 0.002, 70_000.0, P)   # room 20k of 90k gross
    assert sh == 200 and clipped


def test_m01_risk_and_lock():
    assert target_risk_pct("green", "A", P) == 0.002
    assert target_risk_pct("yellow", "B", P) == 0.001
    assert target_risk_pct("red", "C", P) == 0.0
    assert target_risk_pct("red", "D", P) == 0.001
    assert target_risk_pct("red", "A", replace(P, use_vix=False)) == 0.002


# ---------------------------------------------------------------- E-01
def test_fill_at_next_open_and_fill_miss():
    ss = make_ss("AAPL")
    ss.o[21] = 100.0 + 0.05 * ATR + 0.001          # above the limit cap
    closed, book, fn = run(make_day([ss]), [make_sig(ss, 20, stop=99.6)])
    assert closed == [] and rej(fn, 1, "E-01.fill_miss") == 1

    ss = make_ss("AAPL")
    ss.o[21] = 100.0 + 0.05 * ATR                  # exactly at the cap: fills
    closed, book, fn = run(make_day([ss]), [make_sig(ss, 20, stop=99.6)])
    assert len(closed) == 1
    pos = closed[0]
    assert pos.entry_bar == 21 and np.isclose(pos.entry, 100.025 + 0.02)


def test_gate_rejections():
    ss = make_ss("NVDA")
    day = make_day([ss], m02=True)
    _, _, fn = run(day, [make_sig(ss, 8, stop=99.6)])            # 10:15 close < 10:30, bucket B
    assert rej(fn, 1, "M-02") == 1
    day = make_day([make_ss("NVDA")], regime="red")
    _, _, fn = run(day, [make_sig(day.syms["NVDA"], 20, stop=99.6)])
    assert rej(fn, 1, "M-01") == 1
    day = make_day([make_ss("AAPL")])
    day.blackout[20] = True
    _, _, fn = run(day, [make_sig(day.syms["AAPL"], 20, stop=99.6)])
    assert rej(fn, 1, "M-03") == 1
    day = make_day([make_ss("AAPL", c01_block=True)])
    _, _, fn = run(day, [make_sig(day.syms["AAPL"], 20, stop=99.6)])
    assert rej(fn, 1, "C-01") == 1
    day = make_day([make_ss("AAPL")])
    day.r01_ok[20] = False
    _, _, fn = run(day, [make_sig(day.syms["AAPL"], 20, stop=99.6)])
    assert rej(fn, 1, "R-01") == 1


# ---------------------------------------------------------------- caps and correlation lock
def _cap_day(symbols):
    sss = [make_ss(s, atr=1.0) for s in symbols]
    return make_day(sss), sss


def test_bucket_cap():
    day, sss = _cap_day(["AAPL", "MSFT", "META"])
    sigs = [make_sig(s, 20, stop=99.6, body_atr=b) for s, b in zip(sss, (1.5, 2.0, 1.6))]
    closed, _, fn = run(day, sigs, p=replace(P, corr_lock_mode="priority"))
    assert [x.symbol for x in closed] == ["MSFT"]                 # highest Body/ATR
    assert rej(fn, 1, "CAP-BUCKET") == 2


def test_global_cap():
    day, sss = _cap_day(["AAPL", "NVDA", "AMAT", "PWR"])
    sigs = [make_sig(s, 20, stop=99.6, body_atr=b) for s, b in zip(sss, (1.5, 1.6, 1.7, 1.8))]
    closed, _, fn = run(day, sigs, p=replace(P, corr_lock_mode="priority"))
    assert sorted(x.symbol for x in closed) == ["AMAT", "NVDA", "PWR"]
    assert rej(fn, 1, "CAP-GLOBAL") == 1


def test_global_cap_counts_open_positions():
    day, sss = _cap_day(["AAPL", "NVDA", "AMAT", "PWR"])
    sigs = [make_sig(s, 10 + 2 * i, stop=99.6) for i, s in enumerate(sss)]   # different bars
    closed, _, fn = run(day, sigs)
    assert len(closed) == 3 and rej(fn, 1, "CAP-GLOBAL") == 1


def test_correlation_lock_same_bar():
    day, sss = _cap_day(["AAPL", "NVDA"])
    sigs = [make_sig(sss[0], 20, stop=99.6, body_atr=1.5), make_sig(sss[1], 20, stop=99.6, body_atr=2.5)]
    closed, _, fn = run(day, sigs)
    assert [x.symbol for x in closed] == ["NVDA"] and rej(fn, 1, "CORR-LOCK") == 1


def test_one_trade_per_symbol():
    ss = make_ss("AAPL")
    closed, _, fn = run(make_day([ss]), [make_sig(ss, 10, stop=99.6), make_sig(ss, 40, stop=99.6)])
    assert len(closed) == 1 and rej(fn, 1, "ONE_TRADE") == 1


# ---------------------------------------------------------------- X-05
def test_circuit_breaker_two_losses():
    a, m, n = make_ss("AAPL"), make_ss("MSFT"), make_ss("NVDA")
    set_bar(a, 12, 100.0, 100.05, 99.5, 99.6)      # stop 99.6 hit
    set_bar(m, 22, 100.0, 100.05, 99.5, 99.6)
    day = make_day([a, m, n])
    sigs = [make_sig(a, 10, stop=99.6), make_sig(m, 20, stop=99.6), make_sig(n, 30, stop=99.6)]
    closed, _, fn = run(day, sigs)
    assert [x.exit_reason for x in closed] == ["stop", "stop"]
    assert rej(fn, 1, "X-05") == 1


def test_circuit_breaker_minus_2r():
    a, n = make_ss("AAPL"), make_ss("NVDA")
    set_bar(a, 12, 99.0, 99.1, 98.9, 99.0)         # gap through stop: fill at open, < -2R
    flat_from(a, 13, 99.0)
    day = make_day([a, n])
    closed, _, fn = run(day, [make_sig(a, 10, stop=99.6), make_sig(n, 30, stop=99.6)])
    assert len(closed) == 1 and closed[0].r_net() < -2.0
    assert np.isclose(closed[0].fills[0]["px"], 99.0)
    assert rej(fn, 1, "X-05") == 1


# ---------------------------------------------------------------- exits
def test_t1_then_breakeven_stop():
    ss = make_ss("AAPL")
    set_bar(ss, 13, 100.0, 100.6, 99.95, 100.5)    # T1 = entry 100.02 + 1.25 x 0.42 = 100.545
    set_bar(ss, 14, 100.5, 100.55, 100.0, 100.1)   # BE = 100.04 touched
    closed, _, _ = run(make_day([ss]), [make_sig(ss, 10, stop=99.6)])
    pos = closed[0]
    assert [f["kind"] for f in pos.fills] == ["t1", "be_stop"]
    assert np.isclose(pos.fills[0]["px"], 100.545) and np.isclose(pos.fills[1]["px"], 100.04)
    assert pos.shares_raw == 299 and pos.clipped and pos.fills[0]["shares_raw"] == 149


def test_t1_uses_vwap_when_higher():
    ss = make_ss("AAPL")
    ss.vwap[:] = 100.7                              # VWAP above entry + 1.25R
    set_bar(ss, 13, 100.0, 100.75, 99.95, 100.5)
    pos_closed, _, _ = run(make_day([ss]), [make_sig(ss, 10, stop=99.6, close=100.0)],
                           p=replace(P, vwap_headroom_r=0.0))
    assert np.isclose(pos_closed[0].fills[0]["px"], 100.7)


def test_stop_before_target_same_bar():
    ss = make_ss("AAPL")
    set_bar(ss, 13, 100.0, 100.6, 99.5, 100.5)     # touches T1 and the stop: stop wins
    closed, _, _ = run(make_day([ss]), [make_sig(ss, 10, stop=99.6)])
    assert [f["kind"] for f in closed[0].fills] == ["stop"]


def test_runner_target_clamp():
    from engine.exits import runner_target
    assert runner_target(100, 1, np.nan, P) == 102.5
    assert runner_target(100, 1, 99.0, P) == 102.5
    assert runner_target(100, 1, 103.0, P) == 103.0
    assert runner_target(100, 1, 110.0, P) == 103.5
    assert runner_target(100, 1, 101.0, P) == 102.5


def test_time_stop_at_bar_15():
    ss = make_ss("AAPL")
    closed, _, _ = run(make_day([ss]), [make_sig(ss, 10, stop=99.6)])
    pos = closed[0]
    assert pos.exit_reason == "time_stop"
    assert pos.fills[-1]["ts"] == make_day([ss]).ts[11 + 14]       # 15th bar incl. the entry bar


def test_time_stop_not_if_positive():
    ss = make_ss("AAPL")
    flat_from(ss, 15, 100.2)                        # +0.43R at bar 15 -> no time stop, flatten at 15:50
    closed, _, _ = run(make_day([ss]), [make_sig(ss, 10, stop=99.6)])
    assert closed[0].exit_reason == "eod_flatten"


def test_track3_exempt_and_flatten_1550():
    ss = make_ss("AAPL")
    day = make_day([ss])
    closed, book, _ = run(day, [make_sig(ss, 10, stop=99.6, track=3, kind="t3")])
    pos = closed[0]
    assert pos.exit_reason == "eod_flatten" and pos.fills[-1]["ts"] == day.ts[76]
    assert pos.fills[-1]["ts"].strftime("%H:%M") == "15:50" and book.carried == []


def _carry_setup(rvix):
    ss = make_ss("AAPL")
    flat_from(ss, 30, 100.75)                       # T1 hit at bar 30; mark +1.74R; runner 101.07 not hit
    ss.h[30] = 100.85
    day = make_day([ss], rvix=rvix)
    return ss, day


def test_carry_when_conditions_hold_then_next_day_runner():
    ss, day = _carry_setup(0.90)
    closed, book, _ = run(day, [make_sig(ss, 10, stop=99.6, track=3, kind="t3")])
    assert closed == [] and len(book.carried) == 1
    pos = book.carried[0]
    assert pos.t1_done and pos.carried == 1
    ss2 = make_ss("AAPL", price=101.2)              # next day opens above the runner target
    day2 = make_day([ss2], date=dt.date(2024, 3, 6))
    closed2, book2, _ = run(day2, [], book=book)
    assert closed2[0].exit_reason == "runner" and np.isclose(closed2[0].fills[-1]["px"], 101.2)


def test_no_carry_if_vix_high_or_gain_low():
    ss, day = _carry_setup(0.96)
    closed, book, _ = run(day, [make_sig(ss, 10, stop=99.6, track=3, kind="t3")])
    assert closed[0].exit_reason == "eod_flatten" and book.carried == []
    ss = make_ss("AAPL")
    flat_from(ss, 30, 100.6)                        # +1.38R < 1.50R
    ss.h[30] = 100.85
    closed, book, _ = run(make_day([ss], rvix=0.9), [make_sig(ss, 10, stop=99.6, track=3, kind="t3")])
    assert closed[0].exit_reason == "eod_flatten"


# ---------------------------------------------------------------- costs
def test_sec_fee_by_date():
    assert costs.sec_rate("2024-03-05") == pytest.approx(8.00e-6)
    assert costs.sec_rate("2024-05-22") == pytest.approx(27.80e-6)
    assert costs.sec_rate("2025-06-01") == 0.0
    assert costs.sec_rate("2026-04-04") == pytest.approx(20.60e-6)
    assert costs.sec_rate("2016-03-01") == pytest.approx(21.80e-6)
    assert costs.sec_fee("2024-06-01", 30_000.0) == 0.84                # 0.834 rounded up


def test_taf_cap_and_clearing():
    assert costs.finra_taf(1000, P) == 0.17                              # 0.166 -> up to the cent
    assert costs.finra_taf(100_000, P) == 8.30
    assert costs.buy_fees(300, P) == pytest.approx(1.05)
    assert costs.sell_fees("2025-06-01", 300, 100.0, P) == pytest.approx(1.05 + 0.05)


def test_slippage_tiers():
    assert P.slippage("MSFT") == 0.02 and P.slippage("NVDA") == 0.02
    assert P.slippage("AMD") == 0.03 and P.slippage("MPWR") == 0.05 and P.slippage("CMI") == 0.05


def test_as_traded_factor_1_vs_40():
    """Same adjusted path at f=1 and f=40: identical R before costs; per-share costs scale with shares_raw."""
    def trade(f, p):
        ss = make_ss("AAPL", f=f)
        set_bar(ss, 13, 100.0, 100.6, 99.95, 100.5)
        set_bar(ss, 14, 100.5, 100.55, 99.5, 100.1)  # BE stop
        closed, _, _ = run(make_day([ss]), [make_sig(ss, 10, stop=99.6)], p=p)
        return closed[0]

    p0 = replace(P, slip_tier1=0.0)
    a, b = trade(1.0, p0), trade(40.0, p0)
    assert a.shares_raw == 300 and b.shares_raw == 7                     # 30% cap at $100 / $4000
    assert np.isclose(a.entry * a.f, 100.0) and np.isclose(b.entry * b.f, 4000.0)
    a1, b1 = trade(1.0, P), trade(40.0, P)
    slip_a = a1.shares_raw * 0.02 + sum(x["slip"] for x in a1.fills)
    slip_b = b1.shares_raw * 0.02 + sum(x["slip"] for x in b1.fills)
    assert np.isclose(slip_a, 2 * 0.02 * a1.shares_raw) and np.isclose(slip_b, 2 * 0.02 * b1.shares_raw)
    assert np.isclose(a1.buy_fee, 0.0035 * a1.shares_raw) and np.isclose(b1.buy_fee, 0.0035 * b1.shares_raw)
    # breakeven offset is $0.02 as-traded on both scales
    assert np.isclose((b1.fills[1]["px"] - b1.entry) * b1.f, 0.02)
    assert np.isclose((a1.fills[1]["px"] - a1.entry) * a1.f, 0.02)


def test_as_traded_same_r_before_costs_exact():
    """With no slippage and an even share count, the pre-cost R is identical at f=1 and f=40
    (path: T1 at +1.25R, runner at +2.5R; the $0.02 breakeven offset is as-traded so a BE exit differs by design)."""
    from engine.exits import open_position, process_bar
    p0 = replace(P, slip_tier1=0.0)
    out = []
    for f, sh in ((1.0, 200), (40.0, 4)):
        ss = make_ss("AAPL", f=f)
        set_bar(ss, 13, 100.0, 100.6, 99.95, 100.5)
        set_bar(ss, 14, 100.5, 101.1, 100.45, 101.0)
        day = make_day([ss])
        pos = open_position(make_sig(ss, 10, stop=99.6), ss, day, 11, sh, 200.0, True, "green", p0)
        for t in range(11, 20):
            process_bar(pos, ss, day, t, p0)
        out.append(pos.pnl()[0] / pos.actual_risk)
    assert np.isclose(out[0], out[1])
    assert np.isclose(out[0], 0.5 * 1.25 + 0.5 * 2.5)
