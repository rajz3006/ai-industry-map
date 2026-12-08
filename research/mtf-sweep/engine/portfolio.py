"""Chronological portfolio loop over one session (all symbols, bar by bar).  Owner: H.

Per bar t of a session:
  0. t == flatten bar: carry check (X-03) / flatten (X-04(3)) for every open position.
  1. Pending orders (signals of bar t-1) fill at the open of t (E-01) and are sized (X-02).
  2. Intrabar exits of every open position on bar t (X-01, X-03).
  3. Bar close: X-04 time stop; then X-05 circuit breaker bookkeeping for trades closed on this bar.
  4. Signals at the close of t go through the gates in this order (first failure is logged in the funnel):
     ONE_TRADE, X-05, M-03, M-01, M-02, C-01, R-01, D-04.spread, D-04.headroom, D-04.stop_cap,
     then same-bar ranking by Body/ATR (correlation lock), CAP-BUCKET, CAP-GLOBAL, CORR-LOCK.
Order sizing (X-02) uses fixed equity Params.equity (R-stats); as-traded shares (ENGINE_CONTRACT).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from . import costs
from .exits import Position, close_checks, eod, open_position, process_bar
from .signals import EPS, Day, Funnel, Signal, hhmm


@dataclass
class BookState:
    """State that persists across sessions: positions carried overnight."""
    carried: list = field(default_factory=list)
    closed: list = field(default_factory=list)


def target_risk_pct(regime: str, bucket: str, p) -> float:
    """M-01 target risk; 0.0 = bucket locked."""
    if not p.use_vix:
        return p.risk_green
    if regime == "red":
        return 0.0 if bucket in p.red_locked_buckets else p.risk_red_d
    if regime == "yellow":
        return p.risk_yellow
    return p.risk_green


def size_shares(entry_raw: float, stop_raw: float, risk_pct: float, open_notional: float, p):
    """X-02. Returns (shares_raw, target_risk_$, clipped)."""
    eq = p.equity
    target_risk = eq * risk_pct
    rps = entry_raw - stop_raw
    if rps <= 0 or entry_raw <= 0:
        return 0, target_risk, False
    sh = math.floor(target_risk / rps + 1e-9)
    cap = math.floor(p.notional_cap * eq / entry_raw + 1e-9)
    gross_room = max(p.gross_cap * eq - open_notional, 0.0)
    cap = min(cap, math.floor(gross_room / entry_raw + 1e-9))
    if sh > cap:
        return cap, target_risk, True
    return sh, target_risk, False


def d04_fail(sig: Signal, ss, p) -> str | None:
    """D-04 at the trigger bar close; Entry is estimated by the trigger close."""
    f = float(ss.f)
    if costs.spread_proxy(ss.symbol, p) > p.spread_max_atr5 * sig.atr5 * f + EPS:
        return "D-04.spread"
    entry = sig.close
    r = entry - sig.stop
    if r <= 0:
        return "D-04.stop_cap"
    if np.isfinite(sig.vwap) and entry < sig.vwap and (sig.vwap - entry) < p.vwap_headroom_r * r - EPS:
        return "D-04.headroom"
    if r > p.max_stop_pct * entry + EPS:
        return "D-04.stop_cap"
    return None


def _flatten_bar(day: Day, p) -> int:
    n = day.n
    i = int(np.searchsorted(day.bar_start_min, hhmm(p.flatten_time)))
    return min(i, n - 2) if n >= 2 else n - 1


def run_session(day: Day, signals: list, book: BookState, p, funnel: Funnel) -> list:
    """Simulate one session. Mutates `book` (carried positions). Returns positions closed in this session."""
    n = day.n
    t_flat = _flatten_bar(day, p)
    m02_until = hhmm(p.m02_cooldown_until)
    by_bar: dict[int, list] = {}
    for s in signals:
        by_bar.setdefault(s.bar, []).append(s)

    open_pos: list[Position] = []
    for pos in book.carried:
        if pos.symbol in day.syms:
            open_pos.append(pos)
        else:                                     # no data today: keep carrying
            pass
    still_away = [x for x in book.carried if x.symbol not in day.syms]
    book.carried = []

    closed_today: list[Position] = []
    traded_syms = {x.symbol for x in open_pos}
    pending: list[tuple] = []                     # (signal, risk_pct)
    halted = False
    day_r = 0.0
    consec = 0

    def book_close(pos):
        nonlocal halted, day_r, consec
        closed_today.append(pos)
        funnel.add(pos.track, "trades")
        rn = pos.r_net()
        day_r += rn
        gross, cost, net = pos.pnl()
        consec = consec + 1 if net < 0 else 0
        if day_r <= p.daily_loss_r or consec >= p.max_consec_losses:
            halted = True

    for t in range(n):
        # 0) EOD
        if t == t_flat:
            keep = []
            for pos in open_pos:
                if eod(pos, day.syms[pos.symbol], day, t, p):
                    keep.append(pos)
                else:
                    book_close(pos)
            book.carried = keep
            open_pos = []
            pending = []
            break
        # 1) fills at the open of t
        if pending:
            for sig, risk_pct in pending:
                ss = day.syms[sig.symbol]
                cap_px = sig.close + p.limit_cap_atr5 * sig.atr5
                if not ss.ht[t] or not (ss.o[t] <= cap_px):
                    funnel.rej(sig.track, "E-01.fill_miss")
                    continue
                slip_adj = p.slippage(ss.symbol) / ss.f
                entry_adj = float(ss.o[t]) + slip_adj
                if p.fill_bad_if_below_stop and entry_adj <= sig.stop:
                    funnel.rej(sig.track, "E-01.below_stop")
                    continue
                f = float(ss.f)
                open_notional = sum(x.q_open * x.entry for x in open_pos)
                sh, trisk, clipped = size_shares(entry_adj * f, sig.stop * f, risk_pct, open_notional, p)
                if sh <= 0:
                    funnel.rej(sig.track, "X-02")
                    continue
                pos = open_position(sig, ss, day, t, sh, trisk, clipped, day.regime, p)
                funnel.add(sig.track, "fills")
                open_pos.append(pos)
                traded_syms.add(sig.symbol)
            pending = []
        # 2) intrabar exits
        for pos in open_pos:
            process_bar(pos, day.syms[pos.symbol], day, t, p)
        # 3) bar close: time stop, bookkeeping
        for pos in open_pos:
            if not pos.closed:
                close_checks(pos, day.syms[pos.symbol], day, t, p)
        for pos in [x for x in open_pos if x.closed]:
            book_close(pos)
        open_pos = [x for x in open_pos if not x.closed]
        # 4) new signals at the close of t
        cands = by_bar.get(t)
        if not cands:
            continue
        close_min = int(day.bar_start_min[t]) + 5
        survivors = []
        for sig in cands:
            ss = day.syms[sig.symbol]
            rule = None
            if p.one_trade_per_symbol_session and sig.symbol in traded_syms:
                rule = "ONE_TRADE"
            elif halted:
                rule = "X-05"
            elif p.use_m03 and (day.full_block or day.blackout[t]):
                rule = "M-03"
            elif target_risk_pct(day.regime, sig.bucket, p) <= 0:
                rule = "M-01"
            elif p.use_m02 and day.m02 and sig.bucket in p.m02_buckets and close_min < m02_until:
                rule = "M-02"
            elif p.use_c01 and ss.c01_block:
                rule = "C-01"
            elif p.use_r01 and not day.r01_ok[t]:
                rule = "R-01"
            else:
                rule = d04_fail(sig, ss, p)
            if rule:
                funnel.rej(sig.track, rule)
            else:
                survivors.append(sig)
        survivors.sort(key=lambda s: -s.body_atr)
        accepted = 0
        for sig in survivors:
            in_bucket = sum(1 for x in open_pos if x.bucket == sig.bucket) + \
                sum(1 for x, _ in pending if x.bucket == sig.bucket)
            total = len(open_pos) + len(pending) + len(still_away)
            if sig.symbol in traded_syms or any(x.symbol == sig.symbol for x, _ in pending):
                funnel.rej(sig.track, "ONE_TRADE")
            elif in_bucket >= p.max_per_bucket:
                funnel.rej(sig.track, "CAP-BUCKET")
            elif total >= p.max_positions:
                funnel.rej(sig.track, "CAP-GLOBAL")
            elif p.corr_lock_mode == "one" and accepted >= 1:
                funnel.rej(sig.track, "CORR-LOCK")
            else:
                pending.append((sig, target_risk_pct(day.regime, sig.bucket, p)))
                accepted += 1
    else:
        # session without a flatten bar (should not happen): keep open positions as carried
        book.carried = open_pos
    book.carried += still_away
    book.closed += closed_today
    return closed_today
