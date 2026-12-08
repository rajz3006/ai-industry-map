"""Data checks on the built store (no network). Writes store/CHECKS.md and prints it.

    python -m data_pipeline.checks
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

from . import nyse_calendar as cal
from .common import STORE, SYMBOLS


def m5(sym):
    return pd.read_parquet(STORE / "m5" / f"{sym}.parquet")


def daily(sym):
    return pd.read_parquet(STORE / "daily" / f"{sym}.parquet")


def check_volume(out):
    out += ["## 1. 2026 Q1: 5-min volume vs SIP daily volume", "",
            "RTH grid = 09:30–15:55 bar starts (no closing auction). close_bar = the 16:00 bar (closing auction + 16:00–16:05 prints).",
            "all_5m = every 5-min bar 04:00–20:00. Q1 totals in % of the daily SIP volume; last column = per-day median (p5–p95).", "",
            "| sym | days | RTH grid % | close_bar % | pre+post % | all_5m % | all_5m day median (p5–p95) % |", "|---|---|---|---|---|---|---|"]
    sv = pd.read_parquet(STORE / "session_volume.parquet")
    bad = []
    for sym in SYMBOLS:
        m = m5(sym); d = daily(sym)
        m = m[(m.session >= "2026-01-01") & (m.session <= "2026-03-31")]
        v = m.groupby("session")["volume"].sum()
        s = sv[sv.symbol == sym].set_index("session").reindex(v.index)
        dd = d.set_index("date")["volume"].reindex(v.index)
        assert (abs(s["rth_volume"] - v) < 1).all()
        T = dd.sum()
        r = s["all_5m_volume"] / dd
        a = 100 * s["all_5m_volume"].sum() / T
        out.append(f"| {sym} | {len(v)} | {100*v.sum()/T:.1f} | {100*s.close_bar_volume.sum()/T:.1f} | "
                   f"{100*(s.pre_volume.sum()+s.post_volume.sum())/T:.1f} | {a:.1f} | {100*r.median():.1f} ({100*r.quantile(.05):.1f}–{100*r.quantile(.95):.1f}) |")
        if not 95 <= a <= 101:
            bad.append(sym)
    out += ["", f"all_5m outside 95–101% of daily: {', '.join(bad) or 'none'}.", ""]


def check_splits(out):
    out += ["## 2. Split continuity", ""]
    for sym, ex in [("NVDA", "2024-06-10"), ("AVGO", "2024-07-15"), ("CMI", None)]:
        m = m5(sym)
        if ex:
            prev = cal.previous_trading_day(ex).isoformat()
            a = m[(m.session == prev) & m.has_trade].iloc[-1]
            b = m[(m.session == ex) & m.has_trade].iloc[0]
            va = m[m.session == prev]["volume"].sum(); vb = m[m.session == ex]["volume"].sum()
            vra = m[m.session == prev]["volume_raw"].sum(); vrb = m[m.session == ex]["volume_raw"].sum()
            out.append(f"- {sym} {prev} last close raw {a.close_raw:.2f} → adj {a.close:.4f}; {ex} first open raw {b.open_raw:.2f} "
                       f"(gap adj {100*(b.open/a.close-1):+.2f}%, raw {100*(b.open_raw/a.close_raw-1):+.2f}%). "
                       f"RTH volume adj {va/1e6:.1f}M → {vb/1e6:.1f}M (raw {vra/1e6:.1f}M → {vrb/1e6:.1f}M).")
        # largest overnight and bar-to-bar adjusted jumps over the whole history
        t = m[m.has_trade]
        j = (t["open"] / t["close"].shift(1) - 1).abs()
        i = j.idxmax()
        out.append(f"- {sym} largest bar-to-bar adjusted jump: {100*j.max():.1f}% at {t.loc[i,'ts']}; "
                   f"split_factor values: {sorted(set(np.round(m.split_factor.unique(), 6)))}.")
    tt = m5("TT"); a = tt[(tt.session == "2020-02-28") & tt.has_trade].iloc[-1]; b = tt[(tt.session == "2020-03-02") & tt.has_trade].iloc[0]
    out.append(f"- TT spin-off 2020-03-02 (price-only factor 1.289): adj gap {100*(b.open/a.close-1):+.2f}%, raw gap {100*(b.open_raw/a.close_raw-1):+.2f}%.")
    d = daily("CMI")
    out += [f"- CMI split_factor all 1: {bool((d.split_factor == 1).all())}.", ""]


def check_msft(out):
    d = daily("MSFT").set_index("date")
    m = m5("MSFT")
    day = pd.Timestamp("2026-12-04")
    c = d.loc[day, "close"] if day in d.index else None
    lb = m[(m.session == day) & m.has_trade]
    out += ["## 3. MSFT 2026-12-04 reference close (450.00)", "",
            f"- daily close {c}, raw {d.loc[day,'close_raw'] if c is not None else None}, Alpaca split {d.loc[day,'close_alpaca_split'] if c is not None else None}; "
            f"last 5-min close (15:55 bar) {lb.close.iloc[-1] if len(lb) else None}. Match: {c is not None and abs(c-450.0) < 0.005}.", ""]


def check_sessions(out):
    out += ["## 4. Sessions vs calendar", "",
            "| sym | m5 first | m5 last | calendar sessions | missing m5 sessions | daily sessions | daily missing vs calendar | daily extra (not in calendar) |",
            "|---|---|---|---|---|---|---|---|"]
    for sym in SYMBOLS:
        m = m5(sym); d = daily(sym)
        per = m.groupby("session")["has_trade"].sum()
        miss = [x.date().isoformat() for x, n in per.items() if n == 0]
        cal_days = {x.isoformat() for x in cal.trading_days_between(d.date.min().date(), d.date.max().date())}
        dd = set(d.date.dt.date.astype(str))
        dm = sorted(cal_days - dd); de = sorted(dd - cal_days)
        out.append(f"| {sym} | {per.index.min().date()} | {per.index.max().date()} | {len(per)} | {len(miss)} {miss[:5] if miss else ''} | "
                   f"{len(d)} | {len(dm)} {dm[:5] if dm else ''} | {len(de)} {de[:5] if de else ''} |")
    out.append("")


def check_grid(out):
    out += ["## 5. Grid sanity", ""]
    for sym in ["MSFT", "EME", "MPWR", "IEF"]:
        m = m5(sym)
        n = m.groupby("session").size()
        hd = m.groupby("session")["is_half_day"].first()
        ok = bool(((n == 78) & ~hd).sum() + ((n == 42) & hd).sum() == len(n))
        bad = m[m.has_trade & ((m.high < m[["open", "close"]].max(axis=1) - 1e-9) | (m.low > m[["open", "close"]].min(axis=1) + 1e-9))]
        out.append(f"- {sym}: grid 78/42 bars per session: {ok}; present {100*m.has_trade.mean():.2f}%; OHLC inconsistent rows: {len(bad)}; "
                   f"by year present %: " + ", ".join(f"{y}:{100*g.has_trade.mean():.0f}" for y, g in m.groupby(m.session.dt.year)))
    out.append("")


def check_dividends(out):
    t = pd.read_parquet(STORE / "div_factors.parquet")
    out += ["## 6. Dividend factors", ""]
    bad = 0
    for sym, g in t.groupby("symbol"):
        ch = g["factor"].to_numpy()
        changed = np.r_[False, ch[1:] != ch[:-1]]
        bad += int((changed & ~g["is_ex_date"].to_numpy()).sum())
    out.append(f"- Factor changes on a non-ex-date session: {bad} (must be 0). Factor = 1 after the last ex-date: "
               f"{bool((t.groupby('symbol')['factor'].last() == 1).all())}. Range {t.factor.min():.4f}..{t.factor.max():.4f}.")
    for sym in ["AAPL", "MSFT"]:
        e = t[(t.symbol == sym) & t.is_ex_date]
        e = pd.concat([e.head(2), e[(e.session >= "2021-01-01")].head(1), e.tail(2)])
        out.append(f"- {sym} sample ex-dates (implied vs corporate actions $/share, as traded): " + "; ".join(
            f"{r.session.date()} {r.implied_dividend:.4f} vs {r.cash_dividend if pd.notna(r.cash_dividend) else 'n/a'} (factor {r.factor:.5f})"
            for r in e.itertuples()))
    out.append("")


def check_iex(out):
    out += ["## 7. IEX vs SIP, 2024 Q1 (5-min RTH grid)", "",
            "trade % = grid bars with a trade. vol ratio = IEX/SIP volume per bar, bars where both traded: median (p25–p75).",
            "day vol % = IEX RTH volume / SIP RTH volume per session, median. low diff = bars (both traded) where",
            "|IEX low / SIP low − 1| > 0.05%; `IEX low higher` = share of those where the IEX low is above the SIP low.", "",
            "| sym | SIP trade % | IEX trade % | vol ratio median (IQR) | day vol % | low diff > 0.05 % | IEX low higher % |",
            "|---|---|---|---|---|---|---|"]
    for sym in SYMBOLS:
        p = STORE / "m5_iex" / f"{sym}.parquet"
        if not p.exists():
            out.append(f"| {sym} | missing | | | | | |"); continue
        a = m5(sym); b = pd.read_parquet(p)
        q = lambda x: x[(x.session >= "2024-01-01") & (x.session <= "2024-03-31")].set_index("ts")
        a, b = q(a), q(b)
        both = a.has_trade & b.has_trade.reindex(a.index, fill_value=False)
        r = (b.volume.reindex(a.index) / a.volume)[both]
        dv = (b.groupby("session").volume.sum() / a.groupby("session").volume.sum()).median()
        ld = (b.low.reindex(a.index) / a.low - 1)[both]
        big = ld.abs() > 0.0005
        out.append(f"| {sym} | {100*a.has_trade.mean():.1f} | {100*b.has_trade.mean():.1f} | {100*r.median():.2f}% "
                   f"({100*r.quantile(.25):.2f}–{100*r.quantile(.75):.2f}) | {100*dv:.2f} | {100*big.mean():.1f} | "
                   f"{100*(ld[big] > 0).mean():.0f} |")
    out.append("")


def main():
    out = ["# Data checks", ""]
    for f in (check_volume, check_splits, check_msft, check_sessions, check_grid, check_dividends, check_iex):
        f(out)
    txt = "\n".join(out)
    (STORE / "CHECKS.md").write_text(txt)
    print(txt)


if __name__ == "__main__":
    sys.exit(main())
