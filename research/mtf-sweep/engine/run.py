"""Backtest driver.  Owner: H.

    from engine.run import run_backtest
    res = run_backtest(Params(), symbols=None, start="2024-01-01", end="2024-12-31")
    res.trades (DataFrame, contract columns), res.equity (daily, fixed $100k and compounding), res.funnel

CLI:  python -m engine.run --start 2024-01-01 --end 2024-12-31 --out runs/<name>/ [--tracks 1,2,3]
      [--no-vix] [--no-breadth] [--feed sip|iex] [--preset t3wide] [--symbols AAPL,MSFT]
      --tracks other than 1,2,3 sets route_enabled_only=False (lead: ablation Runs 04-06 do not re-route).

Adapter (G -> H): features.load_features() gives per-bar frames, daily ctx, session table, basket, R-01, gates,
C-01. This module slices them per session into signals.SymSession / signals.Day (numpy arrays), then calls
signals.scan_day and portfolio.run_session day by day.
L-01 Track 1 reference level is computed here (G's ctx gives daily_pool, pdl; session table gives gap and ORL):
  |gap| < gap_threshold -> min(daily_pool, pdl, ORL); else ORL. Undefined -> Track 1 disqualified (funnel L-01).
"""
from __future__ import annotations

import argparse
import dataclasses
import json
import math
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from .features import load_features
from .gates import blackout_mask
from .params import ROOT, UNIVERSE, Params, bucket_of
from .portfolio import BookState, run_session
from .signals import Day, Funnel, SymSession, scan_day


@dataclass
class Result:
    trades: pd.DataFrame
    equity: pd.DataFrame
    funnel: pd.DataFrame
    params: Params
    seconds: float


# ------------------------------------------------------------------------------------------- adapter
def _session_slices(sess: np.ndarray) -> dict:
    """session values (datetime64) -> {date: (i0, i1)} for a sorted bar frame."""
    if len(sess) == 0:
        return {}
    brk = np.flatnonzero(sess[1:] != sess[:-1]) + 1
    starts = np.r_[0, brk]
    ends = np.r_[brk, len(sess)]
    return {pd.Timestamp(sess[a]): (int(a), int(b)) for a, b in zip(starts, ends)}


class _SymData:
    COLS = ("open", "high", "low", "close", "volume", "vwap_s", "has_trade", "atr5", "vol_sma20", "close_ffill",
            "price_factor", "orl", "bar_idx")

    def __init__(self, sym, bars, ctx, sess, c01):
        self.sym = sym
        self.bucket = bucket_of(sym)
        self.a = {k: bars[k].to_numpy() for k in self.COLS}
        self.ts = bars["ts"].to_numpy()
        self.slices = _session_slices(bars["session"].to_numpy())
        self.ctx = ctx
        self.sess = sess
        self.c01 = c01

    def session(self, date: pd.Timestamp, p: Params) -> SymSession | None:
        sl = self.slices.get(date)
        if sl is None or date not in self.ctx.index:
            return None
        i0, i1 = sl
        a = self.a
        g = lambda k, dt=float: a[k][i0:i1].astype(dt)
        c = self.ctx.loc[date]
        s = self.sess.loc[date] if date in self.sess.index else None
        track = int(c["track"]) if np.isfinite(c["track"]) else 0
        orl = float(s["orl"]) if s is not None else math.nan
        gap = float(s["gap_pct"]) if s is not None else math.nan
        ref = math.nan
        if track == 1 and np.isfinite(orl) and np.isfinite(gap):
            if p.audit_ref_mode == "orl":          # audit diagnostic only (default 'spec')
                ref = orl
            elif abs(gap) < p.gap_threshold:
                cands = [x for x in (c["daily_pool"], c["pdl"], orl) if np.isfinite(x)]
                ref = float(min(cands)) if cands else math.nan
            else:
                ref = orl
        ht = g("has_trade", bool)
        ss = SymSession(
            symbol=self.sym, bucket=self.bucket,
            o=g("open"), h=g("high"), l=g("low"), c=g("close"), v=g("volume"), vwap=g("vwap_s"), ht=ht,
            atr5=g("atr5"), volsma=g("vol_sma20"), close_ffill=g("close_ffill"),
            orl=orl, track=track, ref_level=ref,
            t3_pool=float(c["t3_pool"]) if track == 3 else math.nan,
            gap_off=bool(s["gap_block_applies"]) if (s is not None and track == 3) else False,
            hh20=float(c["runner_high"]), c01_block=bool(self.c01.get(date, False)),
            f=float(a["price_factor"][i0]),
            info={"gap": gap, "track_reason": c.get("track_reason", "")},
        )
        return ss


def _build_days(fs, p: Params, symbols):
    """Generator of signals.Day per session in [start, end]."""
    basket = fs.basket
    r01 = fs.r01
    gates = fs.gates
    c01 = fs.c01
    c01_map = {s: dict(zip(pd.DatetimeIndex(g["date"]), g["c01_block"].to_numpy(bool)))
               for s, g in c01.groupby("symbol")}
    syms = {s: _SymData(s, fs.bars[s], fs.ctx[s], fs.sessions[s], c01_map.get(s, {})) for s in symbols}
    grid = basket.index
    bclose = pd.Series(grid + pd.Timedelta(minutes=5))
    bo = blackout_mask(bclose, gates, p) if p.use_m03 else np.zeros(len(grid), bool)
    gsess = grid.tz_localize(None).normalize()
    slices = _session_slices(gsess.to_numpy())
    r01_ok = r01["r01_ok"].reindex(grid).fillna(False).to_numpy(bool)
    b_ok = basket["breadth_ok"].to_numpy(bool)
    for date, (i0, i1) in slices.items():
        if date not in gates.index:
            continue
        gr = gates.loc[date]
        ts = grid[i0:i1]
        bs = ((ts.hour * 60) + ts.minute).to_numpy()
        day = Day(date=date.date(), bar_start_min=bs, ts=np.array(ts), breadth_ok=b_ok[i0:i1],
                  r01_ok=r01_ok[i0:i1], blackout=bo[i0:i1], full_block=bool(gr["full_day_block"]),
                  regime=str(gr["regime"]), rvix=float(gr["vix_ratio"]), m02=bool(gr["m02_flag"]))
        for s, sd in syms.items():
            ss = sd.session(date, p)
            if ss is not None and len(ss.c) == len(bs):
                day.syms[s] = ss
        yield day


# ------------------------------------------------------------------------------------------- outputs
TRADE_COLS = ["symbol", "bucket", "track", "kind", "date", "signal_ts", "entry_ts", "exit_ts", "exit_date",
              "entry", "stop", "target1", "runner_target", "shares", "notional", "target_risk_$",
              "actual_risk_$", "clipped", "exits", "exit_reason", "gross_$", "cost_$", "net_$", "R_net",
              "R_gross", "regime", "flags", "f", "entry_raw", "stop_raw", "shares_raw", "body_atr", "level",
              "sweep_low", "carried_nights"]


def _trade_row(pos) -> dict:
    gross, cost, net = pos.pnl()
    ar = pos.actual_risk
    sig = pos.signal
    last = pos.fills[-1]
    exits = [{"ts": str(x["ts"]), "kind": x["kind"], "shares_raw": x["shares_raw"],
              "px_raw": round(x["px_raw"], 4)} for x in pos.fills]
    return {
        "symbol": pos.symbol, "bucket": pos.bucket, "track": pos.track, "kind": pos.kind,
        "date": pd.Timestamp(pos.date), "signal_ts": pos.signal_ts, "entry_ts": pos.entry_ts,
        "exit_ts": last["ts"], "exit_date": pd.Timestamp(last["ts"]).tz_localize(None).normalize(),
        "entry": pos.entry, "stop": pos.stop0, "target1": pos.t1_floor, "runner_target": pos.runner,
        "shares": pos.q, "notional": pos.q * pos.entry, "target_risk_$": pos.target_risk,
        "actual_risk_$": ar, "clipped": pos.clipped, "exits": json.dumps(exits), "exit_reason": pos.exit_reason,
        "gross_$": gross, "cost_$": cost, "net_$": net, "R_net": net / ar if ar > 0 else 0.0,
        "R_gross": gross / ar if ar > 0 else 0.0, "regime": pos.regime, "flags": ",".join(pos.flags),
        "f": pos.f, "entry_raw": pos.entry * pos.f, "stop_raw": pos.stop0 * pos.f, "shares_raw": pos.shares_raw,
        "body_atr": sig.body_atr, "level": sig.level, "sweep_low": sig.sweep_low, "carried_nights": pos.carried,
    }


def _equity(trades: pd.DataFrame, dates, p: Params) -> pd.DataFrame:
    idx = pd.DatetimeIndex(sorted(pd.Timestamp(d) for d in dates))
    eq = pd.DataFrame(index=idx)
    eq.index.name = "date"
    if trades.empty:
        eq["pnl_$"] = 0.0
    else:
        eq["pnl_$"] = trades.groupby("exit_date")["net_$"].sum().reindex(idx).fillna(0.0)
    eq["equity_fixed"] = p.equity + eq["pnl_$"].cumsum()
    # compounding: each trade's return on the fixed base is applied to the running equity at its exit
    comp = p.equity
    vals = []
    by_day = {} if trades.empty else {d: g.sort_values("exit_ts")["net_$"].to_numpy()
                                      for d, g in trades.groupby("exit_date")}
    for d in idx:
        for x in by_day.get(d, ()):
            comp *= 1.0 + x / p.equity
        vals.append(comp)
    eq["equity_compound"] = vals
    eq["R_day"] = 0.0 if trades.empty else trades.groupby("exit_date")["R_net"].sum().reindex(idx).fillna(0.0)
    return eq


def run_backtest(params: Params = Params(), symbols=None, start="2024-01-01", end="2024-12-31",
                 feed: str = "sip", fs=None) -> Result:
    t0 = time.time()
    p = params if params.feed == feed else dataclasses.replace(params, feed=feed)
    symbols = list(symbols) if symbols else list(UNIVERSE)
    if fs is None:
        fs = load_features(p, symbols=symbols, start=start, end=end)
    funnel = Funnel()
    book = BookState()
    dates = []
    for day in _build_days(fs, p, symbols):
        dates.append(day.date)
        sigs = scan_day(day, p, funnel)
        run_session(day, sigs, book, p, funnel)
    for pos in book.carried:                 # still open at the end: mark as open, close at last close
        pos.flags.append("open_at_end")
    rows = [_trade_row(x) for x in book.closed]
    trades = pd.DataFrame(rows, columns=TRADE_COLS)
    if not trades.empty:
        trades = trades.sort_values("entry_ts").reset_index(drop=True)
    eq = _equity(trades, dates, p)
    return Result(trades=trades, equity=eq, funnel=funnel.to_frame(), params=p, seconds=time.time() - t0)


# ------------------------------------------------------------------------------------------- summary
def summarize(res: Result) -> dict:
    t = res.trades
    out = {"trades": int(len(t)), "seconds": round(res.seconds, 2)}
    if len(t):
        def stats(x):
            w = x["net_$"] > 0
            gp, gl = x.loc[w, "net_$"].sum(), -x.loc[~w, "net_$"].sum()
            return {"n": int(len(x)), "win_rate": round(float(w.mean()), 4),
                    "avg_R": round(float(x["R_net"].mean()), 4), "sum_R": round(float(x["R_net"].sum()), 3),
                    "avg_R_gross": round(float(x["R_gross"].mean()), 4),
                    "pf": round(float(gp / gl), 3) if gl > 0 else None,
                    "net_$": round(float(x["net_$"].sum()), 2), "clipped_share": round(float(x["clipped"].mean()), 3)}
        out["all"] = stats(t)
        out["by_track"] = {int(k): stats(g) for k, g in t.groupby("track")}
        out["exit_reasons"] = t["exit_reason"].value_counts().to_dict()
        r = t.sort_values("exit_ts")["R_net"].cumsum()
        out["max_dd_R"] = round(float((r.cummax().clip(lower=0) - r).max()), 3)
    f = res.funnel
    rj = f[f["stage"].str.startswith("rej:")].groupby("stage")["count"].sum().sort_values(ascending=False)
    out["top_rejections"] = {k[4:]: int(v) for k, v in rj.head(12).items()}
    out["funnel"] = {int(tr): {r.stage: int(r["count"]) for _, r in g.iterrows()} for tr, g in f.groupby("track")}
    return out


PRESETS = {
    "": {},
    "baseline": {},
    "t3wide": {"t3_sweep_band": False, "t3_sweep_lag_max": 2},
}


def apply_preset(p: Params, name: str) -> Params:
    return dataclasses.replace(p, **PRESETS[name.lower()]) if name else p


def main(argv=None):
    ap = argparse.ArgumentParser(description="MTF Sweep V1.5 backtest")
    ap.add_argument("--start", required=True)
    ap.add_argument("--end", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--feed", default="sip")
    ap.add_argument("--symbols", default="")
    ap.add_argument("--tracks", default="1,2,3")
    ap.add_argument("--no-vix", action="store_true")
    ap.add_argument("--no-breadth", action="store_true")
    ap.add_argument("--preset", default="", help="'t3wide' = t3_sweep_band=False, t3_sweep_lag_max=2")
    a = ap.parse_args(argv)
    tracks = frozenset(int(x) for x in a.tracks.split(","))
    p = Params(tracks=tracks, use_vix=not a.no_vix, use_breadth=not a.no_breadth, feed=a.feed,
               # lead: ablation Runs 04-06 keep each symbol's L-02 track (no re-routing to an enabled track)
               route_enabled_only=(tracks == frozenset({1, 2, 3})))
    p = apply_preset(p, a.preset)
    syms = [s for s in a.symbols.split(",") if s] or None
    res = run_backtest(p, symbols=syms, start=a.start, end=a.end, feed=a.feed)
    out = Path(a.out)
    if not out.is_absolute():
        out = ROOT / out
    out.mkdir(parents=True, exist_ok=True)
    res.trades.to_csv(out / "trades.csv", index=False)
    res.equity.to_csv(out / "equity.csv")
    res.funnel.to_csv(out / "funnel.csv", index=False)
    summ = summarize(res)
    summ["params"] = p.to_dict()
    summ["range"] = [a.start, a.end]
    (out / "summary.json").write_text(json.dumps(summ, indent=2, default=str))
    print(json.dumps({k: v for k, v in summ.items() if k not in ("params", "funnel")}, indent=2, default=str))
    return res


if __name__ == "__main__":
    main()
