"""Download raw Alpaca SIP bars into store/raw/ (resumable, rate-limited, up to 4 workers).

    python -m data_pipeline.fetch_bars [--symbols MSFT,NVDA] [--workers 4] [--only m5|daily|splits|dividends]
    python -m data_pipeline.fetch_bars --feed iex          # IEX 5-min only (history starts 2020-07-27)

Layout:
  store/raw/m5/{SYM}/{YEAR}.parquet   5-min SIP, adjustment=raw, all bars of trading days (04:00-20:00 ET)
  store/raw/daily/{SYM}_{adj}.parquet 1Day SIP, adj in raw/split/all, 2015-01-01 .. last session
  store/raw/m5_iex/{SYM}/{YEAR}.parquet same, feed=iex, 2020+
  store/raw/corporate_actions.parquet forward/reverse splits from /v1/corporate-actions
  store/raw/cash_dividends.parquet    cash dividends from /v1/corporate-actions
A file is skipped when it exists and its sidecar `.through` date >= the target last session.
"""
from __future__ import annotations

import argparse
import logging
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone

import pandas as pd

from . import nyse_calendar as cal
from .common import DAILY_FIRST, M5_FIRST, RAW, SYMBOLS, Alpaca

log = logging.getLogger("fetch")
ARM_FIRST = "2023-09-14"
IEX_FIRST = "2020-01-02"  # request start; Alpaca IEX history actually begins 2020-07-27


def _utc(d: date, minutes: int) -> str:
    t = datetime(d.year, d.month, d.day, tzinfo=cal.NY) + timedelta(minutes=minutes)
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _done(path, through: date) -> bool:
    th = path.with_suffix(".through")
    return path.exists() and th.exists() and th.read_text().strip() >= through.isoformat()


def _mark(path, through: date):
    path.with_suffix(".through").write_text(through.isoformat())


def _frame(bars: list[dict]) -> pd.DataFrame:
    cols = {"t": "ts", "o": "open", "h": "high", "l": "low", "c": "close", "v": "volume", "n": "trade_count", "vw": "vwap"}
    if not bars:
        return pd.DataFrame(columns=list(cols.values()))
    df = pd.DataFrame(bars).rename(columns=cols)[list(cols.values())]
    df["ts"] = pd.to_datetime(df["ts"], utc=True).dt.tz_convert("America/New_York")
    df["volume"] = df["volume"].astype("int64")
    df["trade_count"] = df["trade_count"].fillna(0).astype("int64")
    return df


def fetch_m5_year(api: Alpaca, sym: str, year: int, last: date, feed: str = "sip") -> str:
    path = RAW / ("m5" if feed == "sip" else f"m5_{feed}") / sym / f"{year}.parquet"
    through = min(date(year, 12, 31), last)
    if _done(path, through):
        return f"skip {sym} {year}"
    first = M5_FIRST if feed == "sip" else IEX_FIRST
    days = cal.trading_days_between(max(date(year, 1, 1), date.fromisoformat(first)), through)
    if not days:
        return f"none {sym} {year}"
    start = _utc(days[0], 0)
    end = _utc(days[-1], cal.session_close_minutes(days[-1]))
    df = _frame(api.bars(sym, "5Min", start, end, "raw", feed=feed))
    if len(df):  # keep all bars of trading days (pre, RTH, closing-auction bar, post); build_store splits them
        df = df[df["ts"].dt.date.map(cal.is_trading_day)].reset_index(drop=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(path, index=False, compression="zstd")
    _mark(path, through)
    return f"ok   {feed} {sym} {year}: {len(df)} bars"


def fetch_daily(api: Alpaca, sym: str, adj: str, last: date) -> str:
    path = RAW / "daily" / f"{sym}_{adj}.parquet"
    if _done(path, last):
        return f"skip {sym} daily {adj}"
    df = _frame(api.bars(sym, "1Day", f"{DAILY_FIRST}T00:00:00Z", _utc(last, 23 * 60), adj))
    df["date"] = df["ts"].dt.date.astype(str)
    path.parent.mkdir(parents=True, exist_ok=True)
    df.drop(columns="ts").to_parquet(path, index=False, compression="zstd")
    _mark(path, last)
    return f"ok   {sym} daily {adj}: {len(df)}"


def fetch_splits(api: Alpaca, syms: list[str], last: date) -> str:
    rows, tok = [], None
    while True:
        p = dict(symbols=",".join(syms), types="forward_split,reverse_split", start=DAILY_FIRST, end=last.isoformat(), limit=1000)
        if tok:
            p["page_token"] = tok
        j = api.get("/v1/corporate-actions", **p)
        for kind, lst in (j.get("corporate_actions") or {}).items():
            for r in lst:
                rows.append(dict(symbol=r["symbol"], ex_date=r["ex_date"], old_rate=float(r["old_rate"]),
                                 new_rate=float(r["new_rate"]), kind=kind))
        tok = j.get("next_page_token")
        if not tok:
            break
    path = RAW / "corporate_actions.parquet"
    path.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(rows, columns=["symbol", "ex_date", "old_rate", "new_rate", "kind"]).to_parquet(path, index=False)
    return f"ok   corporate actions: {len(rows)} split rows"


def fetch_dividends(api: Alpaca, syms: list[str], last: date) -> str:
    rows, tok = [], None
    while True:
        p = dict(symbols=",".join(syms), types="cash_dividend", start=DAILY_FIRST, end=last.isoformat(), limit=1000)
        if tok:
            p["page_token"] = tok
        j = api.get("/v1/corporate-actions", **p)
        for r in (j.get("corporate_actions") or {}).get("cash_dividends", []):
            rows.append(dict(symbol=r["symbol"], ex_date=r["ex_date"], rate=float(r["rate"]), special=bool(r.get("special")),
                             foreign=bool(r.get("foreign")), payable_date=r.get("payable_date")))
        tok = j.get("next_page_token")
        if not tok:
            break
    path = RAW / "cash_dividends.parquet"
    path.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(rows, columns=["symbol", "ex_date", "rate", "special", "foreign", "payable_date"]).to_parquet(path, index=False)
    return f"ok   cash dividends: {len(rows)} rows"


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols", default=",".join(SYMBOLS))
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--only", choices=["m5", "daily", "splits", "dividends"])
    ap.add_argument("--feed", choices=["sip", "iex"], default="sip", help="iex = 5-min IEX bars only")
    ap.add_argument("--last", help="last session YYYY-MM-DD (default: last completed session now)")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", stream=sys.stdout)
    syms = [s.strip().upper() for s in a.symbols.split(",") if s.strip()]
    last = date.fromisoformat(a.last) if a.last else cal.last_completed_session()
    log.info("last session %s, %d symbols, %d workers", last, len(syms), a.workers)
    api = Alpaca(per_min=180)

    tasks = []
    if a.feed == "iex":
        for s in syms:
            y0 = int((ARM_FIRST if s == "ARM" else IEX_FIRST)[:4])
            tasks += [(fetch_m5_year, (api, s, y, last, "iex")) for y in range(y0, last.year + 1)]
        a.only = "iex"
    if a.only in (None, "dividends"):
        tasks.append((fetch_dividends, (api, syms, last)))
    if a.only in (None, "splits"):
        tasks.append((fetch_splits, (api, syms, last)))
    if a.only in (None, "daily"):
        tasks += [(fetch_daily, (api, s, adj, last)) for s in syms for adj in ("raw", "split", "all")]
    if a.only in (None, "m5"):
        for s in syms:
            y0 = int((ARM_FIRST if s == "ARM" else M5_FIRST)[:4])
            tasks += [(fetch_m5_year, (api, s, y, last)) for y in range(y0, last.year + 1)]

    failed = 0
    with ThreadPoolExecutor(max_workers=a.workers) as ex:
        futs = {ex.submit(f, *args): (f.__name__, args[1:3]) for f, args in tasks}
        for i, fu in enumerate(as_completed(futs), 1):
            try:
                log.info("[%d/%d] %s (req %d)", i, len(tasks), fu.result(), api.n_requests)
            except Exception as e:  # keep going; rerun resumes
                failed += 1
                log.error("[%d/%d] FAIL %s %s: %s", i, len(tasks), futs[fu][0], futs[fu][1], e)
    log.info("done: %d tasks, %d failed, %d requests", len(tasks), failed, api.n_requests)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
