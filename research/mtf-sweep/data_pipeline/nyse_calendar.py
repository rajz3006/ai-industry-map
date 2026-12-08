"""NYSE trading calendar 2014-2027, ported from src/lib/sweep/calendar.ts (rules, not a list).

Holidays: New Year (Sun->Mon; Saturday Jan 1 not observed), MLK, Presidents, Good Friday, Memorial,
Juneteenth (2022+), Independence, Labor, Thanksgiving, Christmas (Sat->Fri, Sun->Mon), special closures.
Early close (13:00 ET): Jul 3 Mon-Thu, day after Thanksgiving, Dec 24 Mon-Thu.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from functools import lru_cache
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")
REGULAR_CLOSE_MIN = 16 * 60
EARLY_CLOSE_MIN = 13 * 60
OPEN_MIN = 9 * 60 + 30
DEFAULT_BUFFER_MIN = 30
FIRST_YEAR, LAST_YEAR = 2014, 2027
SPECIAL_CLOSURES = {
    date(2018, 12, 5): "National Day of Mourning (George H. W. Bush)",
    date(2025, 1, 9): "National Day of Mourning (Jimmy Carter)",
}


def _nth_weekday(y: int, m: int, dow: int, n: int) -> date:
    """dow: Monday=0 .. Sunday=6 (Python). n=-1 -> last."""
    if n > 0:
        first = date(y, m, 1)
        return first + timedelta(days=(dow - first.weekday()) % 7 + (n - 1) * 7)
    nxt = date(y + (m == 12), m % 12 + 1, 1)
    last = nxt - timedelta(days=1)
    return last - timedelta(days=(last.weekday() - dow) % 7)


def _easter(y: int) -> date:
    a = y % 19; b = y // 100; c = y % 100; d = b // 4; e = b % 4
    f = (b + 8) // 25; g = (b - f + 1) // 3; h = (19 * a + b - d - g + 15) % 30
    i = c // 4; k = c % 4; l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = (h + l - 7 * m + 114) % 31 + 1
    return date(y, month, day)


def _observed(d: date) -> date:
    if d.weekday() == 5:
        return d - timedelta(days=1)
    if d.weekday() == 6:
        return d + timedelta(days=1)
    return d


@lru_cache(maxsize=None)
def nyse_holidays(year: int) -> dict:
    h: dict = {}
    if FIRST_YEAR <= year <= LAST_YEAR:
        ny = date(year, 1, 1)
        if ny.weekday() != 5:
            h[_observed(ny)] = "New Year's Day"
        h[_nth_weekday(year, 1, 0, 3)] = "Martin Luther King Jr. Day"
        h[_nth_weekday(year, 2, 0, 3)] = "Presidents Day"
        h[_easter(year) - timedelta(days=2)] = "Good Friday"
        h[_nth_weekday(year, 5, 0, -1)] = "Memorial Day"
        if year >= 2022:
            h[_observed(date(year, 6, 19))] = "Juneteenth"
        h[_observed(date(year, 7, 4))] = "Independence Day"
        h[_nth_weekday(year, 9, 0, 1)] = "Labor Day"
        h[_nth_weekday(year, 11, 3, 4)] = "Thanksgiving Day"
        h[_observed(date(year, 12, 25))] = "Christmas Day"
        for d, name in SPECIAL_CLOSURES.items():
            if d.year == year:
                h[d] = name
    return h


def _d(x) -> date:
    return x if isinstance(x, date) and not isinstance(x, datetime) else date.fromisoformat(str(x)[:10])


def is_trading_day(x) -> bool:
    d = _d(x)
    return d.weekday() < 5 and d not in nyse_holidays(d.year)


def is_early_close(x) -> bool:
    d = _d(x)
    if not is_trading_day(d) or not (FIRST_YEAR <= d.year <= LAST_YEAR):
        return False
    md = (d.month, d.day)
    if md in ((7, 3), (12, 24)) and d.weekday() <= 3:
        return True
    return d == _nth_weekday(d.year, 11, 3, 4) + timedelta(days=1)


def session_close_minutes(x):
    if not is_trading_day(x):
        return None
    return EARLY_CLOSE_MIN if is_early_close(x) else REGULAR_CLOSE_MIN


def trading_days_between(start, end) -> list[date]:
    s, e = _d(start), _d(end)
    out, d = [], s
    while d <= e:
        if is_trading_day(d):
            out.append(d)
        d += timedelta(days=1)
    return out


def previous_trading_day(x) -> date:
    d = _d(x) - timedelta(days=1)
    while not is_trading_day(d):
        d -= timedelta(days=1)
    return d


def last_completed_session(now: datetime | None = None, buffer_min: int = DEFAULT_BUFFER_MIN) -> date:
    now = (now or datetime.now(tz=NY)).astimezone(NY)
    today = now.date()
    close = session_close_minutes(today)
    if close is not None and now.hour * 60 + now.minute >= close + buffer_min:
        return today
    return previous_trading_day(today)


def session_grid(x) -> list[datetime]:
    """Bar-start times (tz-aware ET) of the full 5-min RTH grid for one session."""
    d = _d(x)
    close = session_close_minutes(d)
    if close is None:
        return []
    base = datetime(d.year, d.month, d.day, tzinfo=NY)
    return [base + timedelta(minutes=m) for m in range(OPEN_MIN, close, 5)]
