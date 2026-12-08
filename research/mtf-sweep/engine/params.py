"""All thresholds of spec V1.5 + lead defaults (ENGINE_CONTRACT.md) as one frozen dataclass.

Defaults == V1.5. Change a value with `dataclasses.replace(Params(), field=value)`.
Fields are grouped by rule id. Times are "HH:MM" strings in America/New_York.
H may add exit/portfolio fields at the end (keep them hashable: numbers, str, tuples, frozensets).
"""
from __future__ import annotations

import dataclasses
import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]          # research/mtf-sweep
STORE = ROOT / "store"
CACHE = ROOT / "cache"

# --- Universe (spec §2.1) --------------------------------------------------------------
BUCKETS: dict[str, tuple[str, ...]] = {
    "A": ("META", "MSFT", "AAPL"),
    "B": ("NVDA", "AVGO", "AMD", "ARM", "QCOM", "MRVL", "MPWR"),
    "C": ("AMAT", "LRCX", "TER", "CDNS", "ANET", "CSCO", "TEL"),
    "D": ("PWR", "EME", "TT", "CMI"),
}
UNIVERSE: tuple[str, ...] = tuple(s for b in "ABCD" for s in BUCKETS[b])   # 21 symbols
BENCHMARKS: tuple[str, ...] = ("QQQ", "IEF", "SPY")
_SYM2BUCKET = {s: b for b, syms in BUCKETS.items() for s in syms}


def bucket_of(symbol: str) -> str:
    return _SYM2BUCKET[symbol]


@dataclass(frozen=True)
class Params:
    # ---------------- data ----------------
    feed: str = "sip"                     # 'sip' -> store/m5, 'iex' -> store/m5_iex
    div_adjust: bool = True               # V1.5 §5.1 dividend back-adjust (daily + 5-min, same factor)

    # ---------------- feature toggles / ablation (§5.3) ----------------
    use_vix: bool = True                  # M-01 (Run 01 = False -> every session Green)
    use_breadth: bool = True              # D-03(2) (Run 02 = False)
    use_m02: bool = True
    use_m03: bool = True
    use_c01: bool = True
    use_r01: bool = True
    tracks: frozenset = frozenset({1, 2, 3})   # Runs 04/05/06 -> {1} / {2} / {3}
    route_enabled_only: bool = True       # L-02 routing picks the highest-priority *enabled* track

    # ---------------- M-01 VIX term structure ----------------
    vix_green_below: float = 0.95         # ratio < 0.95 -> green
    vix_yellow_max: float = 1.00          # 0.95 <= ratio <= 1.00 -> yellow; > 1.00 -> red
    risk_green: float = 0.0020
    risk_yellow: float = 0.0010
    risk_red_d: float = 0.0010
    red_locked_buckets: tuple = ("A", "B", "C")

    # ---------------- M-02 Asia + yen ----------------
    m02_asia_drop: float = -0.015         # strict <
    m02_usdjpy_drop: float = -0.008       # strict <
    m02_buckets: tuple = ("B", "C")
    m02_cooldown_until: str = "10:30"     # triggers of B/C with bar close < 10:30 ignored

    # ---------------- M-03 blackout ----------------
    m03_pre_min: int = 15
    m03_post_min: int = 30
    m03_unscheduled_post_only: bool = True    # 2020 unscheduled FOMC: block only [T, T+30m]
    half_day_block: bool = True

    # ---------------- C-01 earnings ----------------
    c01_hours: float = 24.0
    c01_before_and_after: bool = True     # scheduled: [R-24h, R+24h]; False -> [R-24h, R]
    # unscheduled releases always block [R, R+24h]

    # ---------------- session windows ----------------
    orl_end: str = "09:45"                # ORL = bars starting 09:30..09:40 (known from 09:45 bar on)
    entry_start: str = "09:45"            # earliest bar *close* for entries
    entry_end: str = "15:15"              # latest bar *close* for entries
    flatten_time: str = "15:50"

    # ---------------- L-01 reference level ----------------
    gap_threshold: float = 0.01           # abs(gap) >= 1% -> ORL only

    # ---------------- daily indicators ----------------
    atr_daily_n: int = 14                 # Wilder
    sma_mid_n: int = 50
    sma_long_n: int = 200
    rising_lag: int = 5                   # SMA200[t-1] > SMA200[t-6]
    vol_sma_daily_n: int = 20
    require_sma200: bool = True           # L-02 "missing history -> drop": need SMA200[t-6]
    min_history_sessions: int = 21        # always need ATR14 + vol SMA20

    # ---------------- swing-low pools (§3.4) ----------------
    pivot_k: int = 3                      # 3-bar fractal each side, strict <
    pool_win_min: int = 4                 # pivots in T-4 .. T-20
    pool_win_max: int = 20
    equal_low_atr: float = 0.20           # merge pivots within 0.20 x ATR_14D (level = min of cluster)
    use_sma200_pool: bool = True          # rising SMA200 is a pool

    # ---------------- Track 2 daily sweep ----------------
    dsweep_min_atr: float = 0.15
    dsweep_max_atr: float = 0.75
    t2_max_age: int = 3                   # eligible T+1..T+3

    # ---------------- daily displacement (§3.3, 5 conditions) ----------------
    ddisp_range_atr: float = 1.50
    ddisp_close_loc: float = 0.75
    ddisp_vol_mult: float = 1.50
    ddisp_prior_stats: bool = True        # ATR_14D / SMA(vol,20) taken through the day *before* the candle
    t3_max_age: int = 2                   # displacement on D-1 or D-2
    t3_sweep_lag_max: int = 1             # sweep on displacement day or the day before
    t3_sweep_band: bool = True            # Track 3 sweep uses the same 0.15-0.75 ATR_14D depth band

    # ---------------- Track 3 gap filter / resistance ----------------
    gap_filter_frac: float = 0.50
    resistance_high_n: int = 20           # t-20..t-1
    gap_filter_tracks: tuple = (3,)       # tracks the anti-chasing filter applies to

    # ---------------- 5-min features ----------------
    atr5_n: int = 14                      # Wilder, skips 09:30 bars, prior-bar value
    vol5_sma_n: int = 20                  # prior 20 bars

    # ---------------- S-01 / S-02 ----------------
    sweep_min_atr5: float = 0.15
    sweep_max_atr5: float = 0.60
    reclaim_max_bars: int = 3

    # ---------------- D-01 / D-02 / D-03 ----------------
    disp_body_atr5: float = 1.40
    disp_close_loc: float = 0.75
    disp_wait_bars: int = 1               # trigger on reclaim bar or next bar
    vol_mult_t12: float = 1.40
    vol_mult_t3: float = 1.00
    breadth_num: int = 13
    breadth_den: int = 21
    t3_max_pen_atr5: float = 0.40

    # ---------------- R-01 ----------------
    r01_qqq_atr_mult: float = 1.50
    r01_ief_max_decline: float = 0.0045   # decline from today's 09:30 open

    # ---------------- D-04 / E-01 ----------------
    spread_max_atr5: float = 0.15
    vwap_headroom_r: float = 0.75
    max_stop_pct: float = 0.0080
    limit_cap_atr5: float = 0.05

    # ---------------- X-01 .. X-05 ----------------
    stop_buffer_atr5: float = 0.25
    notional_cap: float = 0.30
    gross_cap: float = 0.90
    max_positions: int = 3
    max_per_bucket: int = 1
    t1_frac: float = 0.50
    t1_r: float = 1.25
    be_offset: float = 0.02
    runner_min_r: float = 2.5
    runner_max_r: float = 3.5
    runner_window: int = 20
    carry_min_r: float = 1.50
    carry_vix_max: float = 0.95
    time_stop_bars: int = 15
    time_stop_r: float = 0.0
    daily_loss_r: float = -2.0
    max_consec_losses: int = 2
    one_trade_per_symbol_session: bool = True

    # ---------------- costs (§5.2 + lead Q4) ----------------
    slip_tier1: float = 0.02              # Bucket A + NVDA
    slip_tier2: float = 0.03              # AVGO AMD ARM QCOM MRVL
    slip_tier3: float = 0.05              # MPWR + Buckets C, D
    spread_proxy_mult: float = 2.0        # proxy spread = 2 x slippage tier
    finra_taf: float = 0.000166
    finra_taf_cap: float = 8.30
    exch_fee: float = 0.0035
    sec_fee_rate: float = 27.80e-6        # $ per $ sold (H may override per period)
    equity: float = 100_000.0

    # ---------------- H fields (signals / portfolio / exits; added by H, defaults documented) ----------------
    rearm_after_cancel: bool = True       # T1/T2: no displacement after reclaim -> level re-arms (False: level dead)
    corr_lock_mode: str = "one"           # same-bar candidates: 'one' = only the top Body/ATR may enter;
                                          # 'priority' = Body/ATR only orders them, caps decide the rest
    be_stop_same_bar: bool = False        # X-03 breakeven stop active only from the bar after T1 (stop-first order)
    time_stop_once: bool = True           # X-04 checked once at the close of bar 15; False -> every close from 15 on
    t1_vwap_prior_bar: bool = True        # X-03 T1 = max(VWAP, entry+1.25R) with VWAP through the prior bar
    fill_bad_if_below_stop: bool = True   # E-01: next open at/below the X-01 stop -> no trade (logged)

    # ---------------- audit fields (Agent V, Phase 2b; diagnosis only, defaults == behaviour before the audit) ----
    audit_ref_mode: str = "spec"          # L-01 Track 1 level: 'spec' = min(pool, PDL, ORL) / ORL on a big gap;
                                          # 'orl' = ORL always (diagnostic: is the min() choice binding?)
    audit_require_above: bool = False     # S-01: count a breach only if the prior bar's close was above the level
                                          # (diagnostic: a level price is already under cannot be "swept")

    # ------------------------------------------------------------------
    def breadth_threshold(self, n_active):
        """ceil(num/den * N) in exact integer math (avoids 13/21*21 = 13.000000000000002)."""
        import numpy as np
        n = np.asarray(n_active, dtype=np.int64)
        return -((-self.breadth_num * n) // self.breadth_den)

    def to_dict(self) -> dict:
        d = dataclasses.asdict(self)
        for k, v in d.items():
            if isinstance(v, (frozenset, set)):
                d[k] = sorted(v)
            elif isinstance(v, tuple):
                d[k] = list(v)
        return d

    # Fields that change the cached feature tables (daily ctx + per-bar features + basket).
    FEATURE_FIELDS = (
        "feed", "div_adjust",
        "atr_daily_n", "sma_mid_n", "sma_long_n", "rising_lag", "vol_sma_daily_n",
        "require_sma200", "min_history_sessions",
        "pivot_k", "pool_win_min", "pool_win_max", "equal_low_atr", "use_sma200_pool",
        "dsweep_min_atr", "dsweep_max_atr", "t2_max_age",
        "ddisp_range_atr", "ddisp_close_loc", "ddisp_vol_mult", "ddisp_prior_stats",
        "t3_max_age", "t3_sweep_lag_max", "t3_sweep_band",
        "gap_filter_frac", "resistance_high_n", "runner_window",
        "atr5_n", "vol5_sma_n", "orl_end",
        "breadth_num", "breadth_den", "r01_qqq_atr_mult", "r01_ief_max_decline",
    )

    def feature_hash(self) -> str:
        d = self.to_dict()
        sub = {k: d[k] for k in self.FEATURE_FIELDS}
        return hashlib.sha1(json.dumps(sub, sort_keys=True).encode()).hexdigest()[:12]

    def slippage(self, symbol: str) -> float:
        if symbol in BUCKETS["A"] or symbol == "NVDA":
            return self.slip_tier1
        if symbol in ("AVGO", "AMD", "ARM", "QCOM", "MRVL"):
            return self.slip_tier2
        return self.slip_tier3
