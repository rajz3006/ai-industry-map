"""M-01: VIX / VIX3M term-structure regime per US trading day D, using D-1 closes (lookahead-safe at 08:45 ET).
Primary: CBOE history CSVs. Fallback/cross-check: yfinance ^VIX ^VIX3M.
Output: store/ref/m01_vix_regime.parquet (+ .csv)."""
import io, requests, pandas as pd, numpy as np
from common import OUT, RAW, sessions

URLS = {"vix": "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv",
        "vix3m": "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX3M_History.csv"}


def cboe(name):
    r = requests.get(URLS[name], headers={"User-Agent": "Mozilla/5.0 research"}, timeout=60, allow_redirects=True)
    r.raise_for_status()
    (RAW / f"cboe_{name}.csv").write_bytes(r.content)
    df = pd.read_csv(io.BytesIO(r.content))
    df.columns = [c.strip().upper() for c in df.columns]
    df["date"] = pd.to_datetime(df["DATE"], format="%m/%d/%Y").dt.date
    return df.set_index("date")["CLOSE"].astype(float).rename(name)


def yf(sym):
    import yfinance as y
    h = y.Ticker(sym).history(start="2015-11-01", end="2026-12-09", auto_adjust=False)
    return pd.Series(h["Close"].values, index=pd.to_datetime(h.index).date)


def main():
    src = {}
    for n, ys in (("vix", "^VIX"), ("vix3m", "^VIX3M")):
        try:
            src[n] = cboe(n); src[n + "_src"] = "cboe"
        except Exception as e:
            print("CBOE failed", n, e); src[n] = yf(ys).rename(n); src[n + "_src"] = "yfinance"
    closes = pd.concat([src["vix"], src["vix3m"]], axis=1).sort_index()
    # cross-check vs yfinance
    try:
        for n, ys in (("vix", "^VIX"), ("vix3m", "^VIX3M")):
            y = yf(ys); j = pd.concat([closes[n], y.rename("y")], axis=1).dropna()
            j = j[j.index >= pd.Timestamp("2016-01-01").date()]
            d = (j[n] - j["y"]).abs()
            print(f"{n}: cboe vs yfinance n={len(j)} max|diff|={d.max():.3f} n>0.05={int((d > 0.05).sum())}")
    except Exception as e:
        print("yfinance cross-check skipped:", e)
    s = sessions()
    rows = []
    cl = closes.dropna()
    idx = list(cl.index)
    import bisect
    for d in s.date:
        i = bisect.bisect_left(idx, d) - 1  # last close strictly before D
        if i < 0:
            rows.append((d, None, None, None)); continue
        pd_ = idx[i]
        rows.append((d, pd_, cl.loc[pd_, "vix"], cl.loc[pd_, "vix3m"]))
    t = pd.DataFrame(rows, columns=["date", "asof_close_date", "vix_prev", "vix3m_prev"])
    t["ratio"] = t.vix_prev / t.vix3m_prev
    t["regime"] = np.select([t.ratio < 0.95, t.ratio <= 1.00, t.ratio > 1.00], ["green", "yellow", "red"], default="missing")
    t["source"] = f"{src['vix_src']}/{src['vix3m_src']}"
    t["asof_rule"] = "D-1 close (last CBOE close strictly before D)"
    t.to_parquet(OUT / "m01_vix_regime.parquet", index=False); t.to_csv(OUT / "m01_vix_regime.csv", index=False)
    stale = (pd.to_datetime(t.date) - pd.to_datetime(t.asof_close_date)).dt.days
    print(t.regime.value_counts().to_dict(), "rows", len(t), t.date.min(), t.date.max(), "max staleness days", stale.max())


if __name__ == "__main__":
    main()
