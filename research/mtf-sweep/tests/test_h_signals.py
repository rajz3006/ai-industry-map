"""Track 1 / 2 / 3 signal state machines (S-01, S-02, D-01, D-02, D-03, gap filter)."""
import numpy as np

from engine.signals import Funnel, scan_symbol
from h_synth import P, disp_bar, make_day, make_ss, set_bar
from dataclasses import replace


def t1_ss(**kw):
    ss = make_ss(track=1, ref_level=99.8, **kw)   # flat lows 99.9 stay above the level
    return ss


def scan(ss, p=P, day=None):
    fn = Funnel()
    day = day or make_day([ss])
    return scan_symbol(ss, day, p, fn), fn


def rej(fn, track, rule):
    return fn.c[(track, "rej:" + rule)]


# ---------------------------------------------------------------- Track 1
def test_t1_basic_signal_on_reclaim_bar():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)        # pen 0.20 = 0.40 ATR
    disp_bar(ss, 11, 99.7)                          # reclaim + displacement
    sigs, fn = scan(ss)
    assert [s.bar for s in sigs] == [11]
    s = sigs[0]
    assert s.track == 1 and s.breach_bar == 10 and s.reclaim_bar == 11
    assert np.isclose(s.sweep_low, 99.6) and np.isclose(s.stop, 99.6 - 0.25 * 0.5)
    assert fn.c[(1, "sweeps")] == 1 and fn.c[(1, "reclaims")] == 1 and fn.c[(1, "triggers")] == 1


def test_t1_depth_noise_ignored():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.75, 99.7)       # pen 0.05 = 0.10 ATR < 0.15 -> noise
    disp_bar(ss, 11, 99.85)
    sigs, fn = scan(ss)
    assert sigs == [] and fn.c[(1, "sweeps")] == 0


def test_t1_depth_lower_bound_inclusive():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.725, 99.7)      # pen 0.075 = exactly 0.15 ATR
    disp_bar(ss, 11, 99.72)
    sigs, _ = scan(ss)
    assert len(sigs) == 1


def test_t1_depth_beyond_max_voids_level():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.45, 99.7)       # pen 0.35 = 0.70 ATR > 0.60
    disp_bar(ss, 11, 99.7)
    set_bar(ss, 30, 99.9, 99.95, 99.6, 99.7)        # a valid sweep later: level already void
    disp_bar(ss, 31, 99.7)
    sigs, fn = scan(ss)
    assert sigs == [] and rej(fn, 1, "S-01") == 1


def test_t1_deeper_low_while_waiting_voids():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    set_bar(ss, 11, 99.7, 99.75, 99.45, 99.6)       # extends the sweep beyond 0.60 ATR
    disp_bar(ss, 12, 99.6)
    sigs, fn = scan(ss)
    assert sigs == [] and rej(fn, 1, "S-01") == 1


def test_t1_opening_bars_never_breach():
    ss = t1_ss()
    set_bar(ss, 2, 99.9, 99.95, 99.6, 99.7)         # 09:40 bar breach: ignored
    disp_bar(ss, 3, 99.85)
    sigs, fn = scan(ss)
    assert sigs == [] and fn.c[(1, "sweeps")] == 0


def test_t1_reclaim_on_bar3_ok():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    set_bar(ss, 11, 99.7, 99.75, 99.65, 99.7)
    set_bar(ss, 12, 99.7, 99.75, 99.65, 99.7)
    disp_bar(ss, 13, 99.7)                          # breach + 3
    sigs, _ = scan(ss)
    assert [s.bar for s in sigs] == [13]


def test_t1_reclaim_bar3_fail_voids_level():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    for t in (11, 12, 13):
        set_bar(ss, t, 99.7, 99.75, 99.65, 99.7)    # bar 3 closes below
    disp_bar(ss, 14, 99.7)
    set_bar(ss, 30, 99.9, 99.95, 99.6, 99.7)
    disp_bar(ss, 31, 99.7)
    sigs, fn = scan(ss)
    assert sigs == [] and rej(fn, 1, "S-02") == 1


def test_t1_no_trade_bar_is_never_breach():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    ss.ht[10] = False
    disp_bar(ss, 11, 99.85)
    sigs, fn = scan(ss)
    assert sigs == [] and fn.c[(1, "sweeps")] == 0


def test_t1_displacement_on_t_plus_1():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    set_bar(ss, 11, 99.7, 99.95, 99.68, 99.9)       # reclaim, small body
    disp_bar(ss, 12, 99.9)                          # T+1 displacement
    sigs, _ = scan(ss)
    assert [s.bar for s in sigs] == [12]


def test_t1_displacement_at_t_plus_2_cancelled():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    set_bar(ss, 11, 99.7, 99.95, 99.68, 99.9)
    set_bar(ss, 12, 99.9, 99.95, 99.85, 99.9)
    disp_bar(ss, 13, 99.9)                          # too late
    sigs, fn = scan(ss)
    assert sigs == [] and rej(fn, 1, "D-01") == 1


def test_t1_d03_volume_and_breadth():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    disp_bar(ss, 11, 99.7, vol=1300.0)              # < 1.40 x 1000
    set_bar(ss, 12, 100.5, 100.55, 100.45, 100.5)
    sigs, fn = scan(ss)
    assert sigs == [] and rej(fn, 1, "D-03.vol") == 1

    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    disp_bar(ss, 11, 99.7)
    set_bar(ss, 12, 100.5, 100.55, 100.45, 100.5)
    day = make_day([ss])
    day.breadth_ok[:] = False
    sigs, fn = scan(ss, day=day)
    assert sigs == [] and rej(fn, 1, "D-03.breadth") == 1
    sigs, _ = scan(ss, p=replace(P, use_breadth=False), day=day)   # ablation Run 02
    assert len(sigs) == 1


def test_t1_close_location_rule():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    set_bar(ss, 11, 99.7, 100.9, 99.68, 100.5, 2000)   # body ok, close loc 0.67 < 0.75
    set_bar(ss, 12, 100.5, 100.55, 100.45, 100.5)
    sigs, fn = scan(ss)
    assert sigs == []


def test_t1_undefined_reference_level():
    ss = make_ss(track=1)
    sigs, fn = scan(ss)
    assert sigs == [] and rej(fn, 1, "L-01") == 1


def test_track_disabled_by_params():
    ss = t1_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    disp_bar(ss, 11, 99.7)
    sigs, _ = scan(ss, p=replace(P, tracks=frozenset({2, 3})))
    assert sigs == []


# ---------------------------------------------------------------- Track 2
def t2_ss():
    ss = make_ss(track=2)            # ORL 99.9
    ss.vwap[:] = 99.6
    return ss


def test_t2_voided_orl_does_not_void_vwap():
    ss = t2_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.5, 99.55)       # ORL pen 0.40 = 0.8 ATR -> void; VWAP pen 0.10 = 0.2 ATR
    disp_bar(ss, 11, 99.55)
    set_bar(ss, 30, 99.9, 99.95, 99.75, 99.8)       # later valid ORL sweep: ORL is void
    disp_bar(ss, 31, 99.8)
    sigs, fn = scan(ss)
    assert [(s.bar, s.kind) for s in sigs] == [(11, "vwap")]
    assert rej(fn, 2, "S-01") == 1


def test_t2_orl_level():
    ss = t2_ss()
    set_bar(ss, 10, 99.9, 99.95, 99.75, 99.8)       # ORL pen 0.15 = 0.3 ATR, above VWAP
    disp_bar(ss, 11, 99.8)
    sigs, _ = scan(ss)
    assert [(s.bar, s.kind) for s in sigs] == [(11, "orl")]
    assert np.isclose(sigs[0].level, 99.9)


def test_t2_vwap_level_frozen_at_breach_bar():
    ss = make_ss(track=2)
    ss.orl = 98.0
    ss.vwap[:] = 99.6
    set_bar(ss, 10, 99.9, 99.95, 99.45, 99.5)       # VWAP 99.6 -> pen 0.15
    ss.vwap[11:] = 100.6                            # VWAP jumps; frozen level stays 99.6
    disp_bar(ss, 11, 99.5)                          # closes 100.3 > 99.6 (but < 100.6)
    sigs, _ = scan(ss)
    assert [(s.bar, s.kind) for s in sigs] == [(11, "vwap")] and np.isclose(sigs[0].level, 99.6)


# ---------------------------------------------------------------- Track 3
def t3_ss():
    ss = make_ss(price=101.0, track=3, t3_pool=99.5)
    ss.orl = 100.0
    ss.vwap[:] = 100.5
    return ss


def test_t3_pullback_trigger_and_stop():
    ss = t3_ss()
    set_bar(ss, 10, 100.9, 100.95, 100.35, 100.6)   # tests VWAP, pen 0.15 = 0.30 ATR
    set_bar(ss, 11, 100.6, 101.2, 100.55, 101.15)   # closes above bar 10 high, vol 1.0x
    sigs, fn = scan(ss)
    assert [s.bar for s in sigs] == [11]
    assert np.isclose(sigs[0].stop, 100.35 - 0.125) and np.isclose(sigs[0].level, 100.5)


def test_t3_penetration_over_040_disqualifies():
    ss = t3_ss()
    set_bar(ss, 10, 100.9, 100.95, 100.25, 100.6)   # pen 0.25 = 0.50 ATR > 0.40
    set_bar(ss, 11, 100.6, 101.2, 100.55, 101.15)
    sigs, fn = scan(ss)
    assert sigs == [] and rej(fn, 3, "D-02.pen") == 1


def test_t3_penetration_at_040_ok():
    ss = t3_ss()
    set_bar(ss, 10, 100.9, 100.95, 100.3, 100.6)    # pen 0.20 = 0.40 ATR
    set_bar(ss, 11, 100.6, 101.2, 100.55, 101.15)
    sigs, _ = scan(ss)
    assert len(sigs) == 1


def test_t3_volume_below_1x_rejected():
    ss = t3_ss()
    set_bar(ss, 10, 100.9, 100.95, 100.35, 100.6)
    set_bar(ss, 11, 100.6, 101.2, 100.55, 101.15, 900.0)
    sigs, fn = scan(ss)
    assert all(s.bar != 11 for s in sigs) and rej(fn, 3, "D-03.vol") >= 1


def test_t3_gap_filter():
    ss = t3_ss()
    ss.gap_off = True
    set_bar(ss, 10, 100.9, 100.95, 100.35, 100.6)
    set_bar(ss, 11, 100.6, 101.2, 100.55, 101.15)
    sigs, fn = scan(ss)
    assert sigs == [] and rej(fn, 3, "GAP") == 1
