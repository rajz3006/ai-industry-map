"""Build the analysis store from store/raw/ (no network).

    python -m data_pipeline.build_store [--feed sip|iex] [--symbols MSFT,NVDA]

Outputs:
  store/splits.parquet      split events used (Alpaca corporate actions, cross-checked with daily raw vs split bars)
  store/m5/{SYM}.parquet    full 5-min RTH grid per session, split-adjusted + raw columns, has_trade flag
  store/daily/{SYM}.parquet daily SIP, raw + locally split-adjusted OHLCV, Alpaca split close, dividend-adjusted close
  store/m5_iex/{SYM}.parquet same grid and columns from feed=iex (2020-07-27+), with --feed iex
  store/div_factors.parquet  dividend back-adjust factors (data_pipeline.div_factors)
  store/MANIFEST.md

Split adjustment: back-adjusted. For a bar on session d, factor(d) = product of split ratios (new/old) with
ex_date > d. Adjusted price = raw / factor, adjusted volume = raw volume * factor. All prices before a split
are rescaled to today's share basis; ratios, returns and ATR multiples are unchanged, so this is safe for
the rules (no level depends on the absolute pre-split price). Raw columns are kept.
Dividends: not applied to 5-min or to the adjusted daily OHLC (intraday rules do not cross ex-dates within a
session). `close_divadj` (Alpaca adjustment=all) is a reference column only.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date

import numpy as np
import pandas as pd

from . import nyse_calendar as cal
from .common import RAW, STORE, SYMBOLS


def derive_splits(sym: str) -> list[tuple[str, float]]:
    """Split events from the step changes in raw_close / alpaca_split_close."""
    r = pd.read_parquet(RAW / "daily" / f"{sym}_raw.parquet")
    s = pd.read_parquet(RAW / "daily" / f"{sym}_split.parquet")
    m = r[["date", "close"]].merge(s[["date", "close"]], on="date", suffixes=("_r", "_s"))
    f = (m["close_r"] / m["close_s"]).to_numpy()
    out = []
    for i in range(1, len(f)):
        step = f[i - 1] / f[i]
        if step > 1.3 or step < 0.77:
            ratio = step if step >= 1 else 1 / round(1 / step)
            out.append((m["date"].iloc[i], float(round(ratio) if step >= 1 else ratio)))
    return out


def build_splits(syms: list[str]) -> pd.DataFrame:
    ca = pd.read_parquet(RAW / "corporate_actions.parquet")
    ca["ratio"] = ca["new_rate"] / ca["old_rate"]
    rows = []
    for sym in syms:
        der = dict(derive_splits(sym))
        cas = {r.ex_date: r.ratio for r in ca[ca.symbol == sym].itertuples()}
        for d in sorted(set(der) | set(cas)):
            ratio = cas.get(d, der.get(d))
            agree = d in cas and d in der and abs(cas[d] - der[d]) < 1e-6
            # Corporate-actions "split" with no matching step in Alpaca split-adjusted daily bars and a
            # non-integer ratio = a spin-off coded as a split (TT 2020-03-02). Share count did not change:
            # adjust prices for continuity, not volume.
            price_only = (d in cas) and (d not in der) and abs(ratio - round(ratio)) > 1e-6 and ratio > 1
            rows.append(dict(symbol=sym, ex_date=d, ratio=float(ratio), adjust_volume=not price_only,
                             kind="spin-off (price only)" if price_only else "split", in_corporate_actions=d in cas,
                             in_daily_bars=d in der, agree=agree))
    return pd.DataFrame(rows, columns=["symbol", "ex_date", "ratio", "adjust_volume", "kind", "in_corporate_actions", "in_daily_bars", "agree"])


def factor_for(dates: pd.Series, splits: pd.DataFrame, volume: bool = False) -> np.ndarray:
    f = np.ones(len(dates))
    ds = dates.astype(str).to_numpy()
    for r in splits.itertuples():
        if volume and not r.adjust_volume:
            continue
        f[ds < r.ex_date] *= r.ratio
    return f


def build_daily(sym: str, splits: pd.DataFrame) -> pd.DataFrame:
    r = pd.read_parquet(RAW / "daily" / f"{sym}_raw.parquet")
    s = pd.read_parquet(RAW / "daily" / f"{sym}_split.parquet")[["date", "close"]].rename(columns={"close": "close_alpaca_split"})
    a = pd.read_parquet(RAW / "daily" / f"{sym}_all.parquet")[["date", "close"]].rename(columns={"close": "close_divadj"})
    d = r.rename(columns={c: f"{c}_raw" for c in ["open", "high", "low", "close", "volume", "vwap"]})
    d = d.merge(s, on="date", how="left").merge(a, on="date", how="left")
    f = factor_for(d["date"], splits)
    for c in ["open", "high", "low", "close", "vwap"]:
        d[c] = d[f"{c}_raw"] / f
    d["volume"] = d["volume_raw"] * factor_for(d["date"], splits, volume=True)
    d["split_factor"] = f
    d["is_half_day"] = d["date"].map(cal.is_early_close)
    d["date"] = pd.to_datetime(d["date"])
    cols = ["date", "open", "high", "low", "close", "volume", "vwap", "trade_count", "close_divadj", "close_alpaca_split",
            "open_raw", "high_raw", "low_raw", "close_raw", "volume_raw", "vwap_raw", "split_factor", "is_half_day"]
    return d[cols]


def build_m5(sym: str, splits: pd.DataFrame, last: date, rawdir: str = "m5") -> tuple[pd.DataFrame, dict]:
    files = sorted((RAW / rawdir / sym).glob("*.parquet"))
    allb = pd.concat([pd.read_parquet(p) for p in files], ignore_index=True).drop_duplicates("ts").sort_values("ts")
    mins = allb["ts"].dt.hour * 60 + allb["ts"].dt.minute
    close = allb["ts"].dt.date.map(lambda x: cal.session_close_minutes(x) or 0)
    raw = allb[(mins >= cal.OPEN_MIN) & (mins < close)]
    seg = np.select([mins < cal.OPEN_MIN, mins < close, mins == close], ["pre", "rth", "close_bar"], "post")
    sv = allb.assign(seg=seg, session=pd.to_datetime(allb["ts"].dt.date)).pivot_table(
        index="session", columns="seg", values="volume", aggfunc="sum", fill_value=0)
    sv = sv.reindex(columns=["pre", "rth", "close_bar", "post"], fill_value=0).astype("int64")
    sv.columns = [f"{c}_volume_raw" for c in sv.columns]
    sv["all_5m_volume_raw"] = sv.sum(axis=1)
    vf = factor_for(pd.Series(sv.index.date), splits, volume=True)
    for c in list(sv.columns):
        sv[c.replace("_raw", "")] = sv[c] * vf
    sv = sv.reset_index().assign(symbol=sym)
    first = raw["ts"].iloc[0].date()
    sessions = cal.trading_days_between(first, last)
    grid = pd.DataFrame({"ts": [t for d in sessions for t in cal.session_grid(d)]})
    grid["ts"] = pd.to_datetime(grid["ts"]).dt.tz_convert("America/New_York")
    df = grid.merge(raw, on="ts", how="left")
    df["session"] = pd.to_datetime(df["ts"].dt.date)
    df["bar_idx"] = df.groupby("session").cumcount().astype("int16")
    df["has_trade"] = df["close"].notna()
    df = df.rename(columns={c: f"{c}_raw" for c in ["open", "high", "low", "close", "vwap"]})
    df["volume_raw"] = df["volume"].fillna(0).astype("int64")
    df["trade_count"] = df["trade_count"].fillna(0).astype("int64")
    f = factor_for(df["session"].dt.date, splits)
    for c in ["open", "high", "low", "close", "vwap"]:
        df[c] = df[f"{c}_raw"] / f
    df["volume"] = df["volume_raw"] * factor_for(df["session"].dt.date, splits, volume=True)
    df["split_factor"] = f
    # close carried forward (adjusted basis, across sessions) for breadth only; not a trade price
    df["close_ffill"] = df["close"].ffill()
    df["is_half_day"] = df["session"].dt.date.map(cal.is_early_close)
    cols = ["ts", "session", "bar_idx", "has_trade", "open", "high", "low", "close", "volume", "vwap", "trade_count",
            "close_ffill", "open_raw", "high_raw", "low_raw", "close_raw", "volume_raw", "vwap_raw", "split_factor", "is_half_day"]
    df = df[cols]
    per = df.groupby("session")["has_trade"].sum()
    missing = [d.date().isoformat() for d, n in per.items() if n == 0]
    stats = dict(first=sessions[0].isoformat(), last=sessions[-1].isoformat(), sessions_calendar=len(sessions),
                 sessions_with_bars=int((per > 0).sum()), missing_sessions=missing, rows=len(df),
                 pct_present=100 * df["has_trade"].mean(), full_days_pct=100 * (per == df.groupby("session").size()).mean(),
                 half_days=int(df.loc[df.is_half_day, "session"].nunique()),
                 raw_bars_outside_grid=int(len(raw) - df["has_trade"].sum()))
    return df, stats, sv


FEEDS = {"sip": ("m5", "m5", "session_volume.parquet"), "iex": ("m5_iex", "m5_iex", "session_volume_iex.parquet")}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols", default=",".join(SYMBOLS))
    ap.add_argument("--feed", choices=["sip", "iex"], default="sip")
    a = ap.parse_args(argv)
    syms = [s.strip().upper() for s in a.symbols.split(",")]
    rawdir, outdir, svname = FEEDS[a.feed]
    (STORE / outdir).mkdir(parents=True, exist_ok=True)
    if a.feed == "sip":
        (STORE / "daily").mkdir(parents=True, exist_ok=True)
        splits = build_splits(syms)
        splits.to_parquet(STORE / "splits.parquet", index=False)
    else:  # IEX reuses the SIP split table (same corporate actions, same TT spin-off rule)
        splits = pd.read_parquet(STORE / "splits.parquet")
    rows, svs = [], []
    for sym in syms:
        sp = splits[splits.symbol == sym]
        th = sorted((RAW / rawdir / sym).glob("*.through"))[-1].read_text().strip()
        drange = ""
        if a.feed == "sip":
            d = build_daily(sym, sp)
            d.to_parquet(STORE / "daily" / f"{sym}.parquet", index=False, compression="zstd")
            drange = f"{d['date'].min().date()} .. {d['date'].max().date()} ({len(d)})"
        m, st, sv = build_m5(sym, sp, date.fromisoformat(th), rawdir)
        svs.append(sv)
        p = STORE / outdir / f"{sym}.parquet"
        m.to_parquet(p, index=False, compression="zstd")
        st.update(sym=sym, mb=p.stat().st_size / 1e6, daily=drange,
                  splits=", ".join(f"{r.ex_date} x{r.ratio:g}" for r in sp.itertuples()) or "none")
        rows.append(st)
        print(a.feed, sym, f"{st['pct_present']:.2f}", len(st["missing_sessions"]), f"{st['mb']:.1f} MB", flush=True)
    pd.concat(svs, ignore_index=True).to_parquet(STORE / svname, index=False, compression="zstd")
    (STORE / "raw" / f"_stats_{a.feed}.json").write_text(json.dumps(rows, indent=1))
    if a.feed == "sip":
        from . import div_factors
        div_factors.main()
    write_manifest()


def _table(rows, with_daily):
    out = []
    for st in rows:
        ms = st["missing_sessions"]
        miss = ", ".join(ms[:6]) + (" ..." if len(ms) > 6 else "")
        line = (f"| {st['sym']} | {st['first']} | {st['last']} | {st['sessions_calendar']} | {st['sessions_with_bars']} | "
                f"{len(ms)}{' (' + miss + ')' if miss else ''} | {st['pct_present']:.2f} | {st['full_days_pct']:.1f} | "
                f"{st['half_days']} | {st['splits']} |")
        out.append(line + (f" {st['daily']} |" if with_daily else "") + f" {st['mb']:.1f} |")
    return "\n".join(out), sum(st["mb"] for st in rows)


def write_manifest():
    splits = pd.read_parquet(STORE / "splits.parquet")
    hd = [d.isoformat() for y in range(2016, 2027) for d in cal.trading_days_between(f"{y}-01-01", f"{y}-12-31") if cal.is_early_close(d)]
    def load(feed):
        f = STORE / "raw" / f"_stats_{feed}.json"
        return json.loads(f.read_text()) if f.exists() else []
    sip_t, sip_mb = _table(load("sip"), True)
    iex_rows = load("iex")
    iex_t, iex_mb = _table(iex_rows, False)
    hdr = "| sym | first | last | sessions (calendar) | with bars | missing sessions | present % | full days % | half-days | splits applied |"
    iex_md = (f"{hdr} m5_iex MB |\n|---|---|---|---|---|---|---|---|---|---|---|\n{iex_t}\n\nTotal IEX m5 size: {iex_mb:.0f} MB."
              if iex_rows else "not built")
    ds = STORE / "div_factors_summary.parquet"
    div_md = "not built"
    if ds.exists():
        dv = pd.read_parquet(ds)
        dv["first_ex"] = dv.first_ex.dt.date; dv["last_ex"] = dv.last_ex.dt.date
        dv["min_factor"] = dv.min_factor.round(4); dv["max_dev_vs_alpaca"] = dv.max_dev_vs_alpaca.map(lambda x: f"{100*x:.3f}%")
        div_md = dv.to_markdown(index=False)
    txt = f"""# MTF sweep data store — MANIFEST

Built by `python -m data_pipeline.build_store` (SIP, also builds daily, splits, div_factors) and
`python -m data_pipeline.build_store --feed iex`, from `store/raw/` (fetched by `python -m data_pipeline.fetch_bars`
and `python -m data_pipeline.fetch_bars --feed iex`). Checks: `python -m data_pipeline.checks` → `CHECKS.md`.
Source: Alpaca market data, free plan. Calendar: port of `src/lib/sweep/calendar.ts` (`data_pipeline/nyse_calendar.py`).
`store/ref/` belongs to the macro/catalyst agent and has its own MANIFEST.

## Files

- `m5/{{SYM}}.parquet` — SIP (`feed=sip`, `adjustment=raw`). One row per bar of the full 5-min RTH grid of every NYSE
  session from the symbol's first session to the last fetched session. 78 bars on a normal day, 42 on a half-day
  (last bar 12:55; late prints after 13:00 are dropped). `ts` = bar start, tz America/New_York. `session` = session date.
  `bar_idx` 0 = 09:30 bar.
  - `has_trade` = False → Alpaca had no bar (no trade in the 5 min). OHLC/vwap are NaN there, volume 0. Not forward-filled.
  - `close_ffill` = last traded adjusted close carried forward (also across sessions). For breadth only, never a fill price.
  - `open high low close vwap volume` = split-adjusted (local factors, float64). `*_raw` = as traded. `split_factor` = price divisor.
- `m5_iex/{{SYM}}.parquet` — IEX (`feed=iex`, `adjustment=raw`), identical grid, columns and split / spin-off handling.
  Alpaca IEX history starts **2020-07-27** (nothing earlier for any symbol; ARM from 2023-09-14). IEX volume is IEX's own
  prints only (a few % of consolidated); compare IEX only with IEX baselines (spec V1.5 §5.1).
  Alpaca IEX history holes (re-fetch gives the same): 2025-03-10 no bars for any symbol; 2024-12-23 partial for all
  (about 11 bars, ends 10:20 ET); 2021-10-25 no bars for ANET, TEL, PWR, TT, CMI. Treat these as no-data sessions
  in the Stage 2 audit. IEX `has_trade` is low for thin names (EME 50%, MPWR 65%, CMI 78%, IEF 84% of bars).
- `daily/{{SYM}}.parquet` — 1Day SIP from a 2015-01-01 request (SIP history starts 2016-01-04). Raw and locally
  split-adjusted OHLCV, plus `close_alpaca_split` (Alpaca adjustment=split, rounded) and `close_divadj` (Alpaca adjustment=all).
  Daily volume is the full consolidated day volume (includes pre/post market), not RTH only.
- `div_factors.parquet` — one row per symbol and SIP daily session: `factor` (back-adjust multiplier: split-adjusted
  price × factor = split + dividend adjusted; volume unchanged), `alpaca_factor` (raw ratio close_divadj/close_alpaca_split,
  normalised; has rounding noise), `is_ex_date`, `cash_dividend` (corporate-actions $/share, as traded), `implied_dividend`
  (from the factor step × prior raw close), `source`. Apply the same session factor to daily and 5-min bars of that session.
  Summary per symbol: `div_factors_summary.parquet` and the table below.
- `session_volume.parquet` / `session_volume_iex.parquet` — per symbol and session, 5-min volume by segment: `pre`
  (04:00–09:25 bar starts), `rth` (the grid), `close_bar` (the bar that starts at the close, 16:00 or 13:00: holds the
  closing-auction print, often 20–25% of the day for SIP mega caps), `post`, and `all_5m`. Split-adjusted and `_raw`.
  The RTH grid does NOT contain the closing auction; the 09:30 bar does contain the opening auction (SIP).
- `splits.parquet` — split events used, for both feeds. Source: Alpaca `/v1/corporate-actions`, cross-checked with step
  changes of raw/split daily closes (`in_corporate_actions`, `in_daily_bars`, `agree`, `adjust_volume`, `kind`).
- `raw/` — downloaded data as received: `m5/` and `m5_iex/` per symbol per year (all bars of trading days, 04:00–20:00),
  `daily/`, `corporate_actions.parquet`, `cash_dividends.parquet`, `.through` resume markers, `_stats_*.json`.

## Adjustment policy

- Split: back-adjusted locally. factor(d) = product of ratios (new/old) of splits with ex_date > d. price/factor,
  volume×factor. Back-adjusting uses future split events, but only as a scale; ratios, returns, ATR multiples and
  relative-volume ratios are identical to point-in-time values, so no rule sees lookahead. Raw columns are kept.
- Spin-off coded as a split by Alpaca corporate actions (TT 2020-03-02, 1000:1289, Ingersoll Rand Industrial
  spin-off): prices are adjusted by 1.289 for continuity (the raw close fell 22% that day), volume is not (the share
  count did not change). Alpaca's own `adjustment=split` bars use 1.137 there; `close_alpaca_split` keeps that value.
- Dividends: the bar files are not dividend-adjusted. Use `div_factors.parquet` (V1.5 §5.1): multiply OHLC/vwap of
  session d (daily and 5-min) by factor(d). Like splits, this is a back-adjustment (scale only).
  The factor comes from Alpaca's adjustment=all / adjustment=split daily closes, cleaned into a step function that
  changes only on ex-dates. Ex-dates = corporate-actions cash dividends plus steps seen in the Alpaca ratio but missing
  from corporate actions (TT 2016–2019; several Nov/Dec 2026 ex-dates not yet listed). Known gaps: Alpaca's own
  adjustment=all has no SPY dividend before 2016-06-17 (the 2016-03-18 dividend is missing, factor error ≈ 0.5% for
  2016-01..03 SPY sessions). `cash_dividend` for TT/TEL (`foreign` issuers) is sometimes net of withholding
  (e.g. TT 2023-06 0.5625 = 0.75 × 0.75); the factor does not use it.

## Per symbol — SIP 5-min (`m5/`)

`present %` = bars with a trade / grid bars. `full days %` = sessions with all grid bars present.
Missing sessions = calendar sessions with zero bars.

{hdr} daily range (rows) | m5 MB |
|---|---|---|---|---|---|---|---|---|---|---|---|
{sip_t}

Total SIP m5 size: {sip_mb:.0f} MB.

## Per symbol — IEX 5-min (`m5_iex/`)

{iex_md}

## Dividend factors (`div_factors.parquet`)

`max_dev_vs_alpaca` = largest |alpaca_factor / factor − 1| (Alpaca rounding noise). `amount_match_*` = ex-dates where
implied_dividend is within 1% / 5% of the corporate-actions amount (misses are rounding on low split-adjusted prices,
e.g. NVDA before 2024).

{div_md}

## Half-days 2016–2026 (calendar rule, 13:00 close)

{", ".join(hd)}

## Split events

{splits.to_markdown(index=False) if len(splits) else "none"}
"""
    (STORE / "MANIFEST.md").write_text(txt)


if __name__ == "__main__":
    sys.exit(main())
