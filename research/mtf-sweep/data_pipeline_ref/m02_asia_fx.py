"""M-02: Asian overnight + yen carry relay, per US trading day D (evaluated 08:45 ET).
- N225 / KS11 daily closes (yfinance). ret(D) = close on local date D / previous local close - 1.
  Both cash closes (01:00-02:30 ET) are before 08:45 ET -> safe. No local session on D -> NaN (no signal for that leg).
- USD/JPY: HistData.com free M1 bid bars. HistData documents its stamps as fixed EST, but a 20-day check against
  Dukascopy ticks shows they follow New York local time WITH DST (summer is off by 1 h under fixed EST), so they are
  localized as America/New_York.
  px(08:45 ET, D) = close of the last M1 bar that ends at or before 08:45 ET on D.
  px(17:00 ET, D-1) = close of the last M1 bar that ends at or before 17:00 ET on the previous US session date.
  Bid instead of mid: spread ~0.3 pips, negligible against a 0.8% threshold.
  Dukascopy tick feed was too slow (~0.1 file/s, 503/429) for 11 years. It fills HistData holes (Feb-Jul 2023 mornings,
  a few single days, and the tail after HistData's last bar) and gives the 20-day spot check (m02_fill_dukascopy.py ->
  raw/dukascopy_points.csv, mid = (bid+ask)/2 of last tick <= target). Run order: m02 -> m02_fill_dukascopy -> m02.
- flag = (N225 < -1.5% OR KS11 < -1.5%) AND USDJPY < -0.8%   (lead default Q2)
Output: store/ref/m02_asia_fx.parquet (+ .csv)."""
import io, re, zipfile, time, requests, pandas as pd, numpy as np
from common import OUT, RAW, sessions, NY

HD = RAW / "histdata"; HD.mkdir(exist_ok=True)
S = requests.Session(); S.headers["User-Agent"] = "Mozilla/5.0"


def hd_download(year, month=None):
    name = f"USDJPY_M1_{year}" + (f"{month:02d}" if month else "") + ".zip"
    p = HD / name
    if p.exists() and p.stat().st_size > 1000:
        return p
    u = f"https://www.histdata.com/download-free-forex-historical-data/?/ascii/1-minute-bar-quotes/usdjpy/{year}" + (f"/{month}" if month else "")
    r = S.get(u, timeout=60)
    form = dict(re.findall(r'name="(\w+)" id="\w+" value="([^"]*)"', r.text))
    if "tk" not in form:
        return None
    resp = S.post("https://www.histdata.com/get.php", data=form, headers={"Referer": u}, timeout=180)
    if resp.status_code != 200 or not resp.content.startswith(b"PK"):
        return None
    p.write_bytes(resp.content); time.sleep(1)
    return p


def load_fx():
    files = [hd_download(y) for y in range(2015, 2026)]
    for m in range(1, 13):
        f = hd_download(2026, m)
        if f is None:
            print("histdata 2026 month not available:", m); continue
        files.append(f)
    parts = []
    for f in files:
        if f is None:
            continue
        z = zipfile.ZipFile(f); n = [x for x in z.namelist() if x.endswith(".csv")][0]
        df = pd.read_csv(io.BytesIO(z.read(n)), sep=";", header=None, names=["ts", "o", "h", "l", "c", "v"])
        parts.append(df)
    fx = pd.concat(parts).drop_duplicates("ts")
    # bar start in New York local time -> bar END in UTC
    st = pd.to_datetime(fx.ts, format="%Y%m%d %H%M%S").dt.tz_localize(NY, ambiguous="NaT", nonexistent="NaT")
    fx["end_utc"] = (st + pd.Timedelta(minutes=1)).dt.tz_convert("UTC")
    fx = fx.dropna(subset=["end_utc"]).sort_values("end_utc").set_index("end_utc")["c"].astype(float)
    return fx[~fx.index.duplicated(keep="last")]


def asof_px(fx, ts_utc, max_age_min=30):
    i = fx.index.searchsorted(ts_utc, side="right") - 1
    if i < 0:
        return np.nan, pd.NaT
    t = fx.index[i]
    if (ts_utc - t) > pd.Timedelta(minutes=max_age_min):
        return np.nan, t
    return fx.iloc[i], t


def asia(sym):
    import yfinance as y
    h = y.Ticker(sym).history(start="2015-11-01", end="2026-12-09", auto_adjust=False)
    s = pd.DataFrame({"close": h["Close"].values, "vol": h["Volume"].values}, index=pd.to_datetime(h.index).date)
    s = s[~s.index.duplicated(keep="last")].dropna(subset=["close"])
    s.to_csv(RAW / f"yf_{sym.strip('^')}.csv")
    s["ret"] = s.close / s.close.shift(1) - 1
    s["prev_date"] = pd.Series(s.index, index=s.index).shift(1)
    return s


def main():
    ses = sessions()
    n225, ks11 = asia("^N225"), asia("^KS11")
    fx = load_fx()
    print("fx bars", len(fx), fx.index.min(), fx.index.max())
    from common import trading_calendar
    cal = list(trading_calendar().date)
    prev_us = [cal[cal.index(d) - 1] for d in ses.date]
    dk = RAW / "dukascopy_points.csv"
    dk = pd.read_csv(dk).dropna(subset=["mid"]).set_index("target_et") if dk.exists() else pd.DataFrame(columns=["mid", "tick_utc"])
    rows = []
    for d, p in zip(ses.date, prev_us):
        rec = {"date": d}
        for nm, s in (("n225", n225), ("ks11", ks11)):
            if d in s.index:
                rec[f"{nm}_close"] = s.loc[d, "close"]; rec[f"{nm}_prev_date"] = s.loc[d, "prev_date"]; rec[f"{nm}_ret"] = s.loc[d, "ret"]
            else:
                rec[f"{nm}_close"] = np.nan; rec[f"{nm}_prev_date"] = None; rec[f"{nm}_ret"] = np.nan
        t1 = pd.Timestamp(f"{d} 08:45", tz=NY).tz_convert("UTC")
        px1, a1 = asof_px(fx, t1); s1 = "histdata"
        if np.isnan(px1) and f"{d} 08:45" in dk.index:
            px1, a1, s1 = dk.loc[f"{d} 08:45", "mid"], pd.Timestamp(dk.loc[f"{d} 08:45", "tick_utc"]), "dukascopy"
        t0 = pd.Timestamp(f"{p} 17:00", tz=NY).tz_convert("UTC")
        px0, a0 = asof_px(fx, t0, max_age_min=60); s0 = "histdata"
        if np.isnan(px0) and f"{p} 17:00" in dk.index:
            px0, a0, s0 = dk.loc[f"{p} 17:00", "mid"], pd.Timestamp(dk.loc[f"{p} 17:00", "tick_utc"]), "dukascopy"
        rec.update(usdjpy_0845=px1, usdjpy_0845_bar_end_utc=a1, usdjpy_prev1700=px0, usdjpy_prev1700_bar_end_utc=a0,
                   usdjpy_prev_date=p, usdjpy_src=f"{s0}->{s1}")
        rows.append(rec)
    t = pd.DataFrame(rows)
    t["usdjpy_ret"] = t.usdjpy_0845 / t.usdjpy_prev1700 - 1
    asia_hit = (t.n225_ret < -0.015) | (t.ks11_ret < -0.015)
    t["asia_signal_available"] = t.n225_ret.notna() | t.ks11_ret.notna()
    t["fx_signal_available"] = t.usdjpy_ret.notna()
    t["flag"] = asia_hit & (t.usdjpy_ret < -0.008)
    t["asof_rule"] = "Asia: local close on D (before 08:45 ET); FX: last M1 bar ending <=08:45 ET D vs <=17:00 ET prev US session"
    t["source"] = "yfinance ^N225 ^KS11; HistData M1 USDJPY bid"
    for c in ("usdjpy_0845_bar_end_utc", "usdjpy_prev1700_bar_end_utc"):
        t[c] = pd.to_datetime(t[c], utc=True)
    t.to_parquet(OUT / "m02_asia_fx.parquet", index=False); t.to_csv(OUT / "m02_asia_fx.csv", index=False)
    print("rows", len(t), "flags", int(t.flag.sum()), "asia<-1.5%", int(asia_hit.sum()), "jpy<-0.8%", int((t.usdjpy_ret < -0.008).sum()),
          "no asia", int((~t.asia_signal_available).sum()), "no fx", int((~t.fx_signal_available).sum()))
    print(t[t.flag][["date", "n225_ret", "ks11_ret", "usdjpy_ret"]].to_string())


if __name__ == "__main__":
    main()
