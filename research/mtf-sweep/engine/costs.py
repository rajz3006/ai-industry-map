"""Friction model (spec V1.5 §5.2 + lead default Q4).  Owner: H.

Per fill side:
  - slippage: Params.slippage(symbol) $/share, applied to the price on BOTH sides (buy +slip, sell -slip).
  - clearing / exchange baseline: Params.exch_fee ($0.0035) per share, both sides.
Sell side only:
  - SEC Section 31 fee: statutory rate (by charge date, table below) x gross sell notional, rounded up to the cent.
  - FINRA TAF: Params.finra_taf ($0.000166) per share sold, capped at Params.finra_taf_cap ($8.30) per sell fill,
    rounded up to the cent.

SEC Section 31 rate table (USD per USD 1,000,000 of covered sales), from SEC Fee Rate Advisories and the
annual / mid-year fee-rate orders (sec.gov press releases 2016-35, 2017-111, 2018-67, 2020-7, 2021-36, 2022-60,
2024-47; fee rate advisories 2025-2, 2026-2; FINRA information notices 2/14/23, 6/9/17, 5/7/18).
The 2019 change date (13.00 -> 20.70) could not be confirmed from a primary source here; 2019-04-01 is used
as an approximation (only affects 2019 Q1 fees by < $0.01 per typical trade).
"""
from __future__ import annotations

import bisect
import datetime as _dt
import math

# (effective charge date, $ per $1M sold)
SEC_FEE_TABLE: tuple[tuple[str, float], ...] = (
    ("2015-01-01", 18.40),
    ("2016-02-16", 21.80),
    ("2017-07-04", 23.10),
    ("2018-05-22", 13.00),
    ("2019-04-01", 20.70),   # approximate date, see module docstring
    ("2020-02-18", 22.10),
    ("2021-02-25", 5.10),
    ("2022-05-14", 22.90),
    ("2023-02-27", 8.00),
    ("2024-05-22", 27.80),
    ("2025-05-14", 0.00),
    ("2026-04-04", 20.60),
)
_SEC_DATES = [_dt.date.fromisoformat(d) for d, _ in SEC_FEE_TABLE]
_SEC_RATES = [r for _, r in SEC_FEE_TABLE]


def _as_date(d) -> _dt.date:
    if isinstance(d, _dt.datetime):
        return d.date()
    if isinstance(d, _dt.date):
        return d
    if hasattr(d, "date"):              # pandas Timestamp / numpy datetime64 wrapped
        return d.date()
    return _dt.date.fromisoformat(str(d)[:10])


def sec_rate(date) -> float:
    """Section 31 rate in $ per $ sold on charge date `date`."""
    i = bisect.bisect_right(_SEC_DATES, _as_date(date)) - 1
    return (_SEC_RATES[max(i, 0)]) / 1e6


def _ceil_cent(x: float) -> float:
    return math.ceil(round(x * 100.0, 6)) / 100.0 if x > 0 else 0.0


def sec_fee(date, sell_notional: float) -> float:
    return _ceil_cent(sec_rate(date) * sell_notional)


def finra_taf(shares_sold: int, params) -> float:
    return _ceil_cent(min(params.finra_taf * shares_sold, params.finra_taf_cap))


def clearing_fee(shares: int, params) -> float:
    return params.exch_fee * shares


def buy_fees(shares: int, params) -> float:
    return clearing_fee(shares, params)


def sell_fees(date, shares: int, price: float, params) -> float:
    return clearing_fee(shares, params) + sec_fee(date, shares * price) + finra_taf(shares, params)


def slippage(symbol: str, params) -> float:
    return params.slippage(symbol)


def spread_proxy(symbol: str, params) -> float:
    """D-04(1) proxy: no historical quotes -> spread = spread_proxy_mult x slippage tier (lead default)."""
    return params.spread_proxy_mult * params.slippage(symbol)
