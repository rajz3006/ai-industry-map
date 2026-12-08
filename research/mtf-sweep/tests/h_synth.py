"""Synthetic sessions for H's tests (signals / portfolio / exits / costs)."""
from __future__ import annotations

import datetime as dt
import math

import numpy as np
import pandas as pd

from engine.params import Params, bucket_of
from engine.signals import Day, Signal, SymSession

N = 78
ATR = 0.5
DATE = dt.date(2024, 3, 5)


def bar_starts(n=N):
    return np.array([9 * 60 + 30 + 5 * i for i in range(n)], dtype=int)


def make_ss(symbol="AAPL", n=N, price=100.0, atr=ATR, vol=1000.0, f=1.0, **kw) -> SymSession:
    o = np.full(n, price)
    c = np.full(n, price)
    h = np.full(n, price + 0.1)
    l = np.full(n, price - 0.1)
    ss = SymSession(symbol=symbol, bucket=bucket_of(symbol), o=o, h=h, l=l, c=c,
                    v=np.full(n, vol), vwap=np.full(n, price), ht=np.ones(n, bool),
                    atr5=np.full(n, atr), volsma=np.full(n, vol), close_ffill=c.copy(),
                    orl=price - 0.1, f=f, hh20=math.nan)
    for k, v in kw.items():
        setattr(ss, k, v)
    return ss


def set_bar(ss, t, o, h, l, c, v=None):
    ss.o[t], ss.h[t], ss.l[t], ss.c[t] = o, h, l, c
    ss.close_ffill[t] = c
    if v is not None:
        ss.v[t] = v
    # keep the flat tail consistent after a level change
    return ss


def flat_from(ss, t, price):
    ss.o[t:] = price
    ss.c[t:] = price
    ss.h[t:] = price + 0.1
    ss.l[t:] = price - 0.1
    ss.close_ffill[t:] = price


def make_day(syms, n=N, regime="green", rvix=0.9, m02=False, date=DATE) -> Day:
    bs = bar_starts(n)
    ts = np.array([pd.Timestamp(dt.datetime.combine(date, dt.time(m // 60, m % 60)), tz="America/New_York")
                   for m in bs])
    d = Day(date=date, bar_start_min=bs, ts=ts, breadth_ok=np.ones(n, bool), r01_ok=np.ones(n, bool),
            blackout=np.zeros(n, bool), regime=regime, rvix=rvix, m02=m02)
    for s in syms:
        d.syms[s.symbol] = s
    return d


def disp_bar(ss, t, base, atr=ATR, body_atr=1.6, vol=2000.0):
    """Green displacement candle from `base`: body = body_atr x ATR, close near the high."""
    c = base + body_atr * atr
    set_bar(ss, t, base, c + 0.02, base - 0.02, c, vol)


def make_sig(ss, bar, track=1, stop=None, close=None, body_atr=1.6, kind="ref"):
    close = ss.c[bar] if close is None else close
    stop = close - 0.4 if stop is None else stop
    return Signal(symbol=ss.symbol, bucket=ss.bucket, track=track, kind=kind, bar=bar, close=float(close),
                  open=float(ss.o[bar]), atr5=float(ss.atr5[bar]), level=stop + 0.1, sweep_low=stop + 0.125,
                  stop=float(stop), body_atr=body_atr, vwap=float(ss.vwap[bar]))


P = Params()
