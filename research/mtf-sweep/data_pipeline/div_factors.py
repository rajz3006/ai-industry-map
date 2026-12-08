"""Dividend back-adjust factor table (no network). Writes store/div_factors.parquet.

    python -m data_pipeline.div_factors

factor(symbol, session) = back-adjust multiplier. split-adjusted price x factor = split + dividend adjusted.
Volume is not changed. factor = 1 after the last ex-date and steps down (going back in time) at each ex-date.

Source: Alpaca SIP daily bars, ratio r = close(adjustment=all) / close(adjustment=split) (store/daily columns
close_divadj / close_alpaca_split; both on Alpaca's own split basis, so the TT spin-off basis cancels out).
Alpaca rounds adjusted closes, so r has rounding noise. The table cleans it into a pure step function:
  - ex-dates = Alpaca corporate-actions cash dividends (deduplicated) + steps seen in r but missing there;
  - the factor in each segment between ex-dates = median of r in that segment, divided by r of the last segment.
implied_dividend = (1 - step) x raw close before the ex-date (as-traded $/share). cash_dividend = the
corporate-actions rate (for `foreign` issuers TT and TEL Alpaca reports some amounts net of withholding; the
factor does not use it).
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

from .common import RAW, STORE, SYMBOLS

DETECT_MIN = 4e-4      # min |log step| in r to accept an ex-date missing from corporate actions
PERSIST = 5            # the shift must hold for this many sessions on both sides


def build_symbol(sym: str, ca: pd.DataFrame) -> tuple[pd.DataFrame, list[str]]:
    d = pd.read_parquet(STORE / "daily" / f"{sym}.parquet")[["date", "close_raw", "close_alpaca_split", "close_divadj"]]
    d = d.dropna().reset_index(drop=True)
    dates = d["date"].dt.strftime("%Y-%m-%d").to_numpy()
    r = (d["close_divadj"] / d["close_alpaca_split"]).to_numpy()
    lr = np.log(r)
    cad = ca[ca.symbol == sym].drop_duplicates("ex_date").set_index("ex_date")["rate"]
    ex = {e for e in cad.index if dates[0] < e <= dates[-1]}
    # steps visible in r but absent from corporate actions (persistent level shift)
    # local rounding noise of r: robust sigma of day-to-day log changes over +-30 sessions
    dl = np.abs(np.r_[0, np.diff(lr)])
    noise = 1.4826 * pd.Series(dl).rolling(61, center=True, min_periods=10).median().to_numpy()
    detected = []
    for i in range(PERSIST, len(r) - 1):
        k = min(PERSIST, len(r) - i)          # near the end of the data, accept 2+ sessions after the step
        before = np.median(lr[i - PERSIST:i]); after = np.median(lr[i:i + k])
        thr = max(DETECT_MIN, 6 * noise[i])
        if k >= 2 and after - before > thr and lr[i] - lr[i - 1] > thr and dates[i] not in ex:
            if not any(abs(np.searchsorted(dates, e) - i) <= 2 for e in ex):
                detected.append(dates[i])
    ex |= set(detected)
    ex_sorted = sorted(ex)
    seg = np.searchsorted(np.array(ex_sorted), dates, side="right")      # segment id per session
    seg_r = pd.Series(r).groupby(seg).median()
    f = (seg_r / seg_r.iloc[-1]).reindex(seg).to_numpy()
    out = pd.DataFrame({"symbol": sym, "session": d["date"], "factor": f, "alpaca_factor": r / seg_r.iloc[-1]})
    out["is_ex_date"] = out["session"].dt.strftime("%Y-%m-%d").isin(ex)
    step = np.r_[np.nan, f[:-1] / f[1:]]                                    # f[i-1]/f[i] on ex rows
    out["implied_dividend"] = np.where(out.is_ex_date, (1 - step) * np.r_[np.nan, d["close_raw"].to_numpy()[:-1]], np.nan)
    out["cash_dividend"] = out["session"].dt.strftime("%Y-%m-%d").map(cad).where(out.is_ex_date)
    out["source"] = np.where(~out.is_ex_date, "", np.where(out.cash_dividend.notna(), "corporate_actions", "daily_ratio_only"))
    return out, detected


def main():
    ca = pd.read_parquet(RAW / "cash_dividends.parquet")
    frames, notes = [], []
    for sym in SYMBOLS:
        t, det = build_symbol(sym, ca)
        frames.append(t)
        dev = (t.alpaca_factor / t.factor - 1).abs()
        e = t[t.is_ex_date]
        both = e.dropna(subset=["cash_dividend", "implied_dividend"])
        rel = (both.implied_dividend / both.cash_dividend - 1).abs()
        print("   detected (not in corporate actions):", det)
        notes.append(dict(symbol=sym, ex_dates=len(e), from_corporate_actions=int((e.source == "corporate_actions").sum()),
                          detected_only=len(det), first_ex=e.session.min(), last_ex=e.session.max(),
                          min_factor=t.factor.min(), max_dev_vs_alpaca=dev.max(),
                          amount_match_1pct=f"{int((rel < 0.01).sum())}/{len(both)}",
                          amount_match_5pct=f"{int((rel < 0.05).sum())}/{len(both)}"))
        n = notes[-1]
        print(sym, n["ex_dates"], n["from_corporate_actions"], n["detected_only"], f"{n['min_factor']:.4f}",
              f"dev {n['max_dev_vs_alpaca']:.5f}", n["amount_match_1pct"], n["amount_match_5pct"], flush=True)
    df = pd.concat(frames, ignore_index=True)
    df.to_parquet(STORE / "div_factors.parquet", index=False, compression="zstd")
    pd.DataFrame(notes).to_parquet(STORE / "div_factors_summary.parquet", index=False)


if __name__ == "__main__":
    sys.exit(main())
