"""In-trade management: X-01 hard stop, X-03 T1 + breakeven + runner, overnight carry, X-04 time stop and the
15:50 flatten (spec V1.5 §4).  Owner: H.

Price spaces (ENGINE_CONTRACT "As-traded scale"):
  * Position state (entry, stop, targets) is kept on the ADJUSTED scale, so it lines up with the bars across
    sessions. `q` = adjusted share count = shares_raw x f_entry (so q x adj price = as-traded $).
  * Every per-share $ amount is as-traded: slippage tier and the breakeven offset are converted with the day's
    factor (adj amount = raw amount / f). Fees use as-traded shares (q / f_day) and as-traded notional.

Intrabar order (lead default): gap through the stop at the open -> fill at the open; else stop before target
(if low <= stop the whole position exits at the stop and no target fills on that bar). A target gapped over at the
open fills at the open. Breakeven stop after T1 becomes active from the next bar (Params.be_stop_same_bar).
T1 price = max(VWAP, entry + t1_r x R) where VWAP is the session VWAP through the prior bar (point-in-time;
Params.t1_vwap_prior_bar). Runner target = lead default: highest daily high t-20..t-1 if above entry, clamped to
[entry + 2.5R, entry + 3.5R]; none above entry -> entry + 2.5R.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from . import costs


def runner_target(entry: float, r: float, hh20: float, p) -> float:
    lo, hi = entry + p.runner_min_r * r, entry + p.runner_max_r * r
    if np.isfinite(hh20) and hh20 > entry:
        return float(min(max(hh20, lo), hi))
    return float(lo)


@dataclass
class Position:
    symbol: str
    bucket: str
    track: int
    kind: str
    date: object                 # entry session date
    signal_ts: object
    entry_ts: object
    signal_bar: int
    entry_bar: int
    f: float                     # as-traded factor at entry
    entry: float                 # adj fill price incl. slippage
    entry_ref: float             # adj bar open (before slippage)
    stop0: float                 # initial X-01 stop (adj)
    stop: float                  # live stop (adj)
    shares_raw: int
    target_risk: float
    clipped: bool
    regime: str
    slip_raw: float              # $/share slippage tier
    runner: float = math.nan
    t1_floor: float = math.nan   # entry + 1.25R
    q_open: float = 0.0          # remaining adjusted shares
    t1_done: bool = False
    be_from_bar: int = -1        # breakeven stop active from this bar on the T1 day (same-bar rule)
    be_day: object = None
    bars_held: int = 0
    time_checked: bool = False
    carried: int = 0             # overnight carries so far
    closed: bool = False
    exit_reason: str = ""
    fills: list = field(default_factory=list)
    buy_fee: float = 0.0
    flags: list = field(default_factory=list)
    signal: object = None

    # -------------------------------------------------------------- derived
    @property
    def r(self) -> float:
        return self.entry - self.stop0

    @property
    def q(self) -> float:
        return self.shares_raw * self.f

    @property
    def actual_risk(self) -> float:
        return self.q * self.r

    def unrealized_r(self, price: float) -> float:
        return (price - self.entry) / self.r if self.r > 0 else 0.0

    # -------------------------------------------------------------- fills
    def exit(self, q: float, px: float, reason: str, ts, f_day: float, date, p):
        """Sell q adjusted shares at adjusted price px (before slippage)."""
        q = min(q, self.q_open)
        if q <= 0:
            return
        sh_raw = int(round(q / f_day))
        slip_adj = self.slip_raw / f_day
        fill = px - slip_adj
        fee = costs.sell_fees(date, sh_raw, fill * f_day, p)
        self.fills.append(dict(ts=ts, kind=reason, shares_raw=sh_raw, px=px, fill=fill, px_raw=fill * f_day,
                               gross=q * (px - self.entry_ref), slip=sh_raw * self.slip_raw, fee=fee))
        self.q_open -= q
        if self.q_open <= 1e-9:
            self.q_open = 0.0
            self.closed = True
            self.exit_reason = reason

    def pnl(self):
        gross = sum(x["gross"] for x in self.fills)
        cost = self.buy_fee + self.shares_raw * self.slip_raw + sum(x["slip"] + x["fee"] for x in self.fills)
        net = gross - cost
        return gross, cost, net

    def r_net(self) -> float:
        return self.pnl()[2] / self.actual_risk if self.actual_risk > 0 else 0.0


def open_position(sig, ss, day, t_fill: int, shares_raw: int, target_risk: float, clipped: bool,
                  regime: str, p) -> Position:
    f = float(ss.f)
    slip = p.slippage(ss.symbol)
    ref = float(ss.o[t_fill])
    entry = ref + slip / f
    pos = Position(symbol=ss.symbol, bucket=ss.bucket, track=sig.track, kind=sig.kind, date=day.date,
                   signal_ts=day.ts[sig.bar], entry_ts=day.ts[t_fill], signal_bar=sig.bar, entry_bar=t_fill,
                   f=f, entry=entry, entry_ref=ref, stop0=sig.stop, stop=sig.stop, shares_raw=int(shares_raw),
                   target_risk=target_risk, clipped=clipped, regime=regime, slip_raw=slip, signal=sig)
    r = pos.r
    pos.t1_floor = entry + p.t1_r * r
    pos.runner = runner_target(entry, r, ss.hh20, p)
    pos.q_open = pos.q
    pos.buy_fee = costs.buy_fees(pos.shares_raw, p)
    return pos


def t1_price(pos: Position, ss, t: int, p) -> float:
    if p.t1_vwap_prior_bar:
        vw = ss.vwap[t - 1] if t >= 1 else math.nan
    else:
        vw = ss.vwap[t]
    return float(max(vw, pos.t1_floor)) if np.isfinite(vw) else pos.t1_floor


def process_bar(pos: Position, ss, day, t: int, p) -> None:
    """Intrabar exits on bar t (the entry bar included: the fill is at its open)."""
    if pos.closed or not ss.ht[t]:
        return
    f_day = float(ss.f)
    o, h, l = float(ss.o[t]), float(ss.h[t]), float(ss.l[t])
    ts = day.ts[t]
    stop_active = pos.stop
    if pos.t1_done and not p.be_stop_same_bar and pos.be_day == day.date and t < pos.be_from_bar:
        stop_active = pos.stop0
    stop_reason = "be_stop" if (pos.t1_done and stop_active != pos.stop0) else "stop"
    # 1) gap through the stop at the open
    if o <= stop_active:
        pos.exit(pos.q_open, o, stop_reason, ts, f_day, day.date, p)
        return
    # 2) stop before target
    if l <= stop_active:
        pos.exit(pos.q_open, stop_active, stop_reason, ts, f_day, day.date, p)
        return
    # 3) T1
    if not pos.t1_done:
        t1 = t1_price(pos, ss, t, p)
        if h >= t1:
            half_raw = int(pos.shares_raw * p.t1_frac)
            q1 = pos.q_open if half_raw <= 0 else half_raw * pos.f
            pos.exit(q1, max(o, t1), "t1", ts, f_day, day.date, p)
            pos.t1_done = True
            pos.stop = pos.entry + p.be_offset / pos.f
            pos.be_day, pos.be_from_bar = day.date, t + 1
            if pos.closed:
                return
    # 4) runner target
    if h >= pos.runner:
        pos.exit(pos.q_open, max(o, pos.runner), "runner", ts, f_day, day.date, p)


def close_checks(pos: Position, ss, day, t: int, p) -> None:
    """X-04 time stop at bar close (Tracks 1-2, entry day only, never on a carried position)."""
    pos.bars_held += 1
    if pos.closed or pos.track == 3 or pos.carried > 0:
        return
    if pos.bars_held < p.time_stop_bars or (p.time_stop_once and pos.time_checked):
        return
    pos.time_checked = True
    c = float(ss.close_ffill[t])
    if pos.unrealized_r(c) <= p.time_stop_r:
        pos.exit(pos.q_open, c, "time_stop", day.ts[t], float(ss.f), day.date, p)


def eod(pos: Position, ss, day, t_flat: int, p) -> bool:
    """At the flatten bar open (15:50, or last-but-one bar on half-days): carry or flatten.
    Returns True if the position is carried overnight."""
    if pos.closed:
        return False
    mark = float(ss.close_ffill[t_flat - 1])
    rv = day.rvix
    if pos.unrealized_r(mark) >= p.carry_min_r and np.isfinite(rv) and rv < p.carry_vix_max:
        pos.carried += 1
        return True
    px = float(ss.o[t_flat]) if ss.ht[t_flat] else mark
    pos.exit(pos.q_open, px, "eod_flatten", day.ts[t_flat], float(ss.f), day.date, p)
    return False
