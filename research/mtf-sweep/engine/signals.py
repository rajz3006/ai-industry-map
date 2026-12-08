"""Track 1 / 2 / 3 intraday state machines -> candidate entry signals (spec V1.5 §3.1-3.3, S-01, S-02, D-01..D-03).
Owner: H.

Input is one session of one symbol as plain numpy arrays (`SymSession`) plus the basket arrays of that session
(`Day`). `run.py` builds both from G's feature cache; tests build them synthetically.

Conventions (ENGINE_CONTRACT.md):
  * Bars are 5-min, index 0 = 09:30 bar. `atr5[t]` / `volsma[t]` are prior-bar values (bars up to t-1).
    `vwap[t]` is the session VWAP including bar t. A bar with has_trade=False is never a breach/reclaim/trigger bar.
  * Sweep bars start at `orl_end` (09:45 bar, idx 3); trigger bars must close within [entry_start, entry_end].
  * S-01: breach depth = level - low; >= sweep_min_atr5 x ATR counts, < is noise, > sweep_max_atr5 x ATR voids
    the level for the session. ATR is the breach bar's ATR, frozen while waiting for the reclaim.
  * S-02: reclaim = close > level on breach+1 .. breach+3 (bars without a trade still use up time).
    If breach+3 has not reclaimed, the level is void for the session. A deeper low while waiting extends the
    sweep low (and voids the level if beyond the max depth).
  * D-01/D-03 on the reclaim bar or the next bar (disp_wait_bars). No displacement -> setup cancelled and the
    level re-arms (H default `rearm_after_cancel`). A fired signal also re-arms the level: the portfolio decides
    whether a signal becomes a trade (one trade per symbol per session).
  * Track 2: ORL and VWAP are independent levels (lead default); VWAP level = VWAP at the breach bar close, frozen.
  * Track 3: zones = swept pool, ORL, VWAP[t]. A bar "tests" a zone when low <= zone. Penetration = distance from
    the low to the nearest zone at or above it; > t3_max_pen_atr5 x ATR disqualifies Track 3 for the session.
    Trigger: close > prior bar high and close > tested zone, volume >= vol_mult_t3 x SMA, breadth.
    Stop = pullback low (since the first test of the episode) - stop_buffer x ATR.
"""
from __future__ import annotations

import math
from collections import Counter
from dataclasses import dataclass, field

import numpy as np

EPS = 1e-9          # float tolerance on inclusive thresholds
_FAIL_RANK = {"WINDOW": 0, "D-01": 1, "D-03.vol": 2, "D-03.breadth": 3}


# ---------------------------------------------------------------------------------------------------------------
@dataclass
class SymSession:
    symbol: str
    bucket: str
    o: np.ndarray
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray
    v: np.ndarray
    vwap: np.ndarray            # session VWAP through bar t
    ht: np.ndarray              # has_trade
    atr5: np.ndarray            # prior-bar ATR_14_5m
    volsma: np.ndarray          # prior-bar SMA(Volume,20)_5m
    close_ffill: np.ndarray
    orl: float = math.nan
    track: int = 0              # L-02 routing: 0 = not armed, 1/2/3
    ref_level: float = math.nan  # Track 1 L-01 reference level (locked 09:45)
    t3_pool: float = math.nan   # Track 3 swept pool level
    gap_off: bool = False       # Track 3 anti-chasing gap filter -> no signals today
    hh20: float = math.nan      # highest daily high t-20..t-1 (runner target)
    c01_block: bool = False
    f: float = 1.0              # as-traded scale for this session: raw = adj * f
    info: dict = field(default_factory=dict)


@dataclass
class Day:
    date: object                 # datetime.date
    bar_start_min: np.ndarray    # minutes after midnight ET of each bar start
    ts: np.ndarray               # bar start timestamps (for output)
    breadth_ok: np.ndarray       # bool per bar: basket breadth >= threshold
    r01_ok: np.ndarray           # bool per bar
    blackout: np.ndarray         # bool per bar: True = M-03 blocks entries at this bar close
    full_block: bool = False     # half-day etc.
    regime: str = "green"
    rvix: float = math.nan
    m02: bool = False
    syms: dict = field(default_factory=dict)   # symbol -> SymSession

    @property
    def n(self) -> int:
        return len(self.bar_start_min)


@dataclass
class Signal:
    symbol: str
    bucket: str
    track: int
    kind: str          # 'ref' (T1), 'orl' / 'vwap' (T2), 't3'
    bar: int           # trigger bar index (signal at its close)
    close: float
    open: float
    atr5: float
    level: float
    sweep_low: float   # T1/T2: sweep lowest wick (incl. trigger bar); T3: pullback low
    stop: float        # X-01
    body_atr: float    # correlation-lock priority
    vwap: float        # session VWAP at trigger bar close (D-04 headroom)
    breach_bar: int = -1
    reclaim_bar: int = -1


def hhmm(s: str) -> int:
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def session_windows(day: Day, p) -> tuple[int, int, int]:
    """(first sweep/test bar, first trigger bar, last trigger bar) indices."""
    bs = day.bar_start_min
    start = int(np.searchsorted(bs, hhmm(p.orl_end)))
    close = bs + 5
    first_trig = int(np.searchsorted(close, hhmm(p.entry_start)))
    last_trig = int(np.searchsorted(close, hhmm(p.entry_end), side="right")) - 1
    return start, max(first_trig, start), last_trig


class Funnel:
    """Counter keyed by (track, stage). Stages: routed, sweeps, reclaims, triggers, fills, trades and
    rejections 'rej:<rule id>'."""

    def __init__(self):
        self.c = Counter()

    def add(self, track, stage, k=1):
        self.c[(int(track), stage)] += k

    def rej(self, track, rule, k=1):
        self.c[(int(track), "rej:" + rule)] += k

    def merge(self, other: "Funnel"):
        self.c.update(other.c)

    def to_frame(self):
        import pandas as pd
        rows = [{"track": t, "stage": s, "count": n} for (t, s), n in sorted(self.c.items())]
        return pd.DataFrame(rows, columns=["track", "stage", "count"])


# ---------------------------------------------------------------------------------------------------------------
def _disp_fail(ss: SymSession, day: Day, t: int, p) -> str | None:
    """D-01 + D-03 (Tracks 1-2) on bar t. Returns failing rule id or None."""
    if not ss.ht[t]:
        return "D-01"
    a = ss.atr5[t]
    o, h, l, c = ss.o[t], ss.h[t], ss.l[t], ss.c[t]
    rng = h - l
    if not (np.isfinite(a) and a > 0) or rng <= 0 or c <= o:
        return "D-01"
    if (c - o) < p.disp_body_atr5 * a - EPS or (c - l) / rng < p.disp_close_loc - EPS:
        return "D-01"
    vs = ss.volsma[t]
    if not (np.isfinite(vs) and vs > 0) or ss.v[t] < p.vol_mult_t12 * vs:
        return "D-03.vol"
    if p.use_breadth and not day.breadth_ok[t]:
        return "D-03.breadth"
    return None


def _mk_signal(ss, track, kind, t, level, sweep_low, p, breach=-1, reclaim=-1) -> Signal:
    a = float(ss.atr5[t])
    return Signal(
        symbol=ss.symbol, bucket=ss.bucket, track=track, kind=kind, bar=t,
        close=float(ss.c[t]), open=float(ss.o[t]), atr5=a, level=float(level),
        sweep_low=float(sweep_low), stop=float(sweep_low - p.stop_buffer_atr5 * a),
        body_atr=float((ss.c[t] - ss.o[t]) / a) if a > 0 else 0.0, vwap=float(ss.vwap[t]),
        breach_bar=breach, reclaim_bar=reclaim,
    )


def _sweep_reclaim_machine(ss, day, p, funnel, track, kind, level_fn, start, first_trig, last_trig):
    """Generic S-01/S-02/D-01/D-03 state machine for one level.
    level_fn(t) -> level used to detect a breach at bar t (fixed for ref/ORL, VWAP[t] for VWAP).
    The level is frozen at the breach bar."""
    out = []
    IDLE, BREACHED, WAIT = 0, 1, 2
    state = IDLE
    lvl = math.nan
    a_b = math.nan
    breach_t = reclaim_t = -1
    sweep_low = math.nan
    worst = None
    n = len(ss.c)
    for t in range(start, n):
        if t > last_trig:
            break
        if state == IDLE:
            if not ss.ht[t]:
                continue
            L = level_fn(t)
            a = ss.atr5[t]
            if not (np.isfinite(L) and np.isfinite(a) and a > 0):
                continue
            if getattr(p, "audit_require_above", False) and t > 0:   # audit diagnostic only (default False)
                Lp = level_fn(t - 1)
                if not (np.isfinite(Lp) and ss.close_ffill[t - 1] > Lp):
                    continue
            pen = L - ss.l[t]
            if pen < p.sweep_min_atr5 * a - EPS:
                continue                                   # noise
            if pen > p.sweep_max_atr5 * a + EPS:
                funnel.rej(track, "S-01")                  # structural break: level void
                return out
            funnel.add(track, "sweeps")
            state, lvl, a_b, breach_t, sweep_low = BREACHED, L, a, t, ss.l[t]
            continue
        if state == BREACHED:
            k = t - breach_t
            if ss.ht[t]:
                sweep_low = min(sweep_low, ss.l[t])
                if lvl - sweep_low > p.sweep_max_atr5 * a_b + EPS:
                    funnel.rej(track, "S-01")
                    return out
                if ss.c[t] > lvl:
                    funnel.add(track, "reclaims")
                    reclaim_t = t
                    worst = None
                    state = WAIT
                    # fall through to the trigger check on the reclaim bar itself
            if state == BREACHED:
                if k >= p.reclaim_max_bars:
                    funnel.rej(track, "S-02")
                    return out
                continue
        if state == WAIT:
            fail = _disp_fail(ss, day, t, p) if t >= first_trig else "WINDOW"
            if fail is not None and (worst is None or _FAIL_RANK[fail] > _FAIL_RANK[worst]):
                worst = fail                               # report the most advanced failure
            if fail is None:
                lo = min(sweep_low, ss.l[t])
                funnel.add(track, "triggers")
                out.append(_mk_signal(ss, track, kind, t, lvl, lo, p, breach_t, reclaim_t))
                state = IDLE
            elif t - reclaim_t >= p.disp_wait_bars:
                funnel.rej(track, worst)
                state = IDLE
                if not p.rearm_after_cancel:
                    return out
    return out


def scan_track1(ss: SymSession, day: Day, p, funnel: Funnel) -> list[Signal]:
    if not np.isfinite(ss.ref_level):
        funnel.rej(1, "L-01")
        return []
    s, f, l = session_windows(day, p)
    lvl = float(ss.ref_level)
    return _sweep_reclaim_machine(ss, day, p, funnel, 1, "ref", lambda t: lvl, s, f, l)


def scan_track2(ss: SymSession, day: Day, p, funnel: Funnel) -> list[Signal]:
    s, f, l = session_windows(day, p)
    out = []
    if np.isfinite(ss.orl):
        orl = float(ss.orl)
        out += _sweep_reclaim_machine(ss, day, p, funnel, 2, "orl", lambda t: orl, s, f, l)
    else:
        funnel.rej(2, "L-01")
    out += _sweep_reclaim_machine(ss, day, p, funnel, 2, "vwap", lambda t: ss.vwap[t], s, f, l)
    out.sort(key=lambda x: x.bar)
    # both levels may fire on the same bar: keep one (ORL first)
    seen, uniq = set(), []
    for x in out:
        if x.bar not in seen:
            seen.add(x.bar)
            uniq.append(x)
    return uniq


def scan_track3(ss: SymSession, day: Day, p, funnel: Funnel) -> list[Signal]:
    if ss.gap_off:
        funnel.rej(3, "GAP")
        return []
    s, f, last = session_windows(day, p)
    out = []
    in_ep = False
    pb_low = math.nan
    zone_held = math.nan
    for t in range(s, last + 1):
        if not ss.ht[t]:
            continue
        a = ss.atr5[t]
        if not (np.isfinite(a) and a > 0):
            continue
        lo = ss.l[t]
        zones = [z for z in (ss.t3_pool, ss.orl, ss.vwap[t]) if np.isfinite(z)]
        touched = [z for z in zones if lo <= z]
        if touched:
            nearest = min(touched)
            if nearest - lo > p.t3_max_pen_atr5 * a + EPS:
                funnel.rej(3, "D-02.pen")
                return out
            if not in_ep:
                in_ep = True
                pb_low = lo
                funnel.add(3, "sweeps")             # pullback tests
            else:
                pb_low = min(pb_low, lo)
            zone_held = nearest
        if not in_ep or t < f or t == 0 or not ss.ht[t - 1]:
            continue
        c = ss.c[t]
        if not (c > ss.h[t - 1] and c > zone_held):
            continue
        funnel.add(3, "reclaims")                   # rejection candle (D-02) printed
        vs = ss.volsma[t]
        if not (np.isfinite(vs) and vs > 0) or ss.v[t] < p.vol_mult_t3 * vs:
            funnel.rej(3, "D-03.vol")
            continue
        if p.use_breadth and not day.breadth_ok[t]:
            funnel.rej(3, "D-03.breadth")
            continue
        funnel.add(3, "triggers")
        out.append(_mk_signal(ss, 3, "t3", t, zone_held, pb_low, p))
        in_ep = False                               # a new test starts a new pullback episode
    return out


def scan_symbol(ss: SymSession, day: Day, p, funnel: Funnel) -> list[Signal]:
    """All candidate signals of one symbol for one session (by its L-02 track)."""
    tr = int(ss.track)
    if tr not in (1, 2, 3) or tr not in p.tracks:
        return []
    funnel.add(tr, "routed")
    if tr == 1:
        return scan_track1(ss, day, p, funnel)
    if tr == 2:
        return scan_track2(ss, day, p, funnel)
    return scan_track3(ss, day, p, funnel)


def scan_day(day: Day, p, funnel: Funnel) -> list[Signal]:
    out = []
    for ss in day.syms.values():
        out += scan_symbol(ss, day, p, funnel)
    out.sort(key=lambda x: (x.bar, -x.body_atr))
    return out
