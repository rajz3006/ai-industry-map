"""Agent V audit fields: defaults keep the pre-audit behaviour; the diagnostic switches do what they say."""
from dataclasses import replace

import numpy as np

from engine.params import Params
from engine.signals import Funnel, scan_symbol
from h_synth import P, disp_bar, make_day, make_ss, set_bar


def _scan(ss, p):
    fn = Funnel()
    return scan_symbol(ss, make_day([ss]), p, fn), fn


def test_audit_defaults_equal_current_behaviour():
    assert Params().audit_ref_mode == "spec" and Params().audit_require_above is False
    # audit fields are not feature fields (no cache change)
    assert "audit_ref_mode" not in Params.FEATURE_FIELDS and "audit_require_above" not in Params.FEATURE_FIELDS


def _below_level_session():
    """Track 2 VWAP-like case on a fixed level: price already sits under the level when scanning starts."""
    ss = make_ss(track=1, ref_level=100.5)          # flat price 100 (lows 99.9) is already 0.6 below the level
    return ss


def test_require_above_default_voids_level_already_under():
    ss = _below_level_session()
    sigs, fn = _scan(ss, P)
    assert sigs == [] and fn.c[(1, "rej:S-01")] == 1   # pre-audit behaviour: first bar 'breaches' 1.2 ATR -> void


def test_require_above_true_waits_for_price_above_then_sweeps():
    ss = _below_level_session()
    p = replace(P, audit_require_above=True)
    ss.c[3:] = 100.8; ss.o[3:] = 100.8; ss.h[3:] = 100.9; ss.l[3:] = 100.7; ss.close_ffill[3:] = 100.8  # move above
    set_bar(ss, 10, 100.8, 100.85, 100.3, 100.4)    # pen 0.20 = 0.40 ATR, prior close 100.8 > 100.5
    disp_bar(ss, 11, 100.4)                          # reclaim + displacement
    sigs, fn = _scan(ss, p)
    assert [s.bar for s in sigs] == [11] and fn.c[(1, "rej:S-01")] == 0


def test_require_above_true_same_result_when_price_was_above():
    ss = make_ss(track=1, ref_level=99.8)
    set_bar(ss, 10, 99.9, 99.95, 99.6, 99.7)
    disp_bar(ss, 11, 99.7)
    a, _ = _scan(ss, P)
    b, _ = _scan(ss, replace(P, audit_require_above=True))
    assert [s.bar for s in a] == [s.bar for s in b] == [11]


def test_ref_mode_orl_in_adapter():
    import math
    import pandas as pd
    from engine.run import _SymData
    bars = pd.DataFrame({k: np.ones(78) for k in _SymData.COLS})
    bars["has_trade"] = True
    bars["ts"] = pd.date_range("2024-03-05 09:30", periods=78, freq="5min", tz="America/New_York")
    bars["session"] = pd.Timestamp("2024-03-05")
    d = pd.Timestamp("2024-03-05")
    ctx = pd.DataFrame({"track": [1.0], "daily_pool": [90.0], "pdl": [95.0], "t3_pool": [math.nan],
                        "runner_high": [110.0], "track_reason": ["t1"]}, index=[d])
    sess = pd.DataFrame({"orl": [99.0], "gap_pct": [0.001], "gap_block_applies": [False]}, index=[d])
    sd = _SymData("AAPL", bars, ctx, sess, {})
    assert sd.session(d, P).ref_level == 90.0                                   # spec: min(pool, PDL, ORL)
    assert sd.session(d, replace(P, audit_ref_mode="orl")).ref_level == 99.0    # diagnostic
