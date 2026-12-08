"""Sanity counts per year for MSFT and NVDA. Run: .venv/bin/python -m engine.inspect_features
Writes logs/features_sanity.txt."""
from __future__ import annotations

import io

import numpy as np
import pandas as pd

from .features import load_features
from .params import ROOT, Params


def main(symbols=("MSFT", "NVDA")):
    p = Params()
    fs = load_features(p, symbols=symbols)
    out = io.StringIO()
    out.write(f"features_sanity  params feature_hash={p.feature_hash()}\n\n")
    bk = fs.basket.copy()
    ent = fs.bars["MSFT"].set_index("ts")["in_entry_window"].reindex(bk.index).fillna(False).astype(bool)
    for s in symbols:
        c = fs.ctx[s].copy()
        b = fs.bars[s]
        c["year"] = c.index.year
        b = b.assign(year=b["ts"].dt.year)
        win = b[b["in_entry_window"] & b["has_trade"]]
        atr_pct = (win["atr5"] / win["close"] * 100).groupby(win["year"]).median()
        h = c["history_ok"]
        g = pd.DataFrame({
            "sessions": c.groupby("year").size(),
            "history_ok": h.groupby(c["year"]).sum(),
            "t1_pool": (c["t1_ok"] & h).groupby(c["year"]).sum(),
            "pool_sma200": ((c["daily_pool_src"] == "sma200") & h).groupby(c["year"]).sum(),
            "t2_elig": (c["t2_ok"] & h).groupby(c["year"]).sum(),
            "t3_elig": (c["t3_ok"] & h).groupby(c["year"]).sum(),
            "daily_disp_days": c["ddisp_prev"].groupby(c["year"]).sum(),
            "route_t3": (c["track"] == 3).groupby(c["year"]).sum(),
            "route_t2": (c["track"] == 2).groupby(c["year"]).sum(),
            "route_t1": (c["track"] == 1).groupby(c["year"]).sum(),
            "med_atr5_pct": atr_pct.round(3),
            "med_atr_d_pct": (c["atr_d"] / c["pdc"] * 100).groupby(c["year"]).median().round(2),
        })
        out.write(f"== {s}\n{g.to_string()}\n")
        out.write(f"totals: {g.drop(columns=['med_atr5_pct', 'med_atr_d_pct']).sum().to_dict()}\n\n")
    bw = bk[ent]
    yb = pd.DataFrame({
        "median_up_count": bw["up_count"].groupby(bw.index.year).median(),
        "mean_up_count": bw["up_count"].groupby(bw.index.year).mean().round(2),
        "breadth_ok_share": bw["breadth_ok"].groupby(bw.index.year).mean().round(3),
        "active": bw["active_count"].groupby(bw.index.year).max(),
    })
    out.write("== basket breadth (entry-window bars 09:40-15:10 starts)\n" + yb.to_string() + "\n\n")
    r = fs.r01.loc[ent[ent].index]
    out.write("== R-01 share OK in entry window by year\n" +
              r.groupby(r.index.year)[["qqq_ok", "ief_ok", "r01_ok"]].mean().round(3).to_string() + "\n\n")
    g = fs.gates
    out.write("== gates by year (sessions)\n" + pd.DataFrame({
        "red": (g.regime == "red").groupby(g.index.year).sum(),
        "yellow": (g.regime == "yellow").groupby(g.index.year).sum(),
        "m02": g.m02_flag.groupby(g.index.year).sum(),
        "m03_any": (g.blackouts.map(len) > 0).groupby(g.index.year).sum(),
        "half_day": g.full_day_block.groupby(g.index.year).sum(),
    }).to_string() + "\n")
    txt = out.getvalue()
    path = ROOT / "logs" / "features_sanity.txt"
    path.parent.mkdir(exist_ok=True)
    path.write_text(txt)
    print(txt)


if __name__ == "__main__":
    main()
