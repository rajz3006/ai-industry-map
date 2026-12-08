"""Fill USD/JPY points that HistData lacks (2023 morning hole, tail after HistData end) from Dukascopy tick files,
and spot-check 20 random HistData points. Output: store/ref/raw/dukascopy_points.csv
(target_et, leg, mid, tick_utc). Run m02_asia_fx.py first (it reads the gaps), then re-run it to merge."""
import lzma, struct, time, random, requests, pandas as pd
from concurrent.futures import ThreadPoolExecutor
from common import OUT, RAW, NY

DK = RAW / "dukascopy"; DK.mkdir(exist_ok=True)
S = requests.Session(); S.headers["User-Agent"] = "Mozilla/5.0"


def hour_file(h_utc):
    p = DK / f"USDJPY_{h_utc:%Y%m%d_%H}.bi5"
    if p.exists():
        return p.read_bytes()
    u = f"https://datafeed.dukascopy.com/datafeed/USDJPY/{h_utc.year}/{h_utc.month-1:02d}/{h_utc.day:02d}/{h_utc.hour:02d}h_ticks.bi5"
    for k in range(12):
        try:
            r = S.get(u, timeout=90)
            if r.status_code == 200:
                p.write_bytes(r.content); return r.content
        except Exception:
            pass
        time.sleep(3 + 3 * k)
    raise RuntimeError("dukascopy failed " + u)


def ticks(h_utc):
    b = hour_file(h_utc)
    if not b:
        return []
    raw = lzma.decompress(b)
    out = []
    for i in range(len(raw) // 20):
        ms, ask, bid, _, _ = struct.unpack(">IIIff", raw[i * 20:i * 20 + 20])
        out.append((h_utc + pd.Timedelta(milliseconds=ms), (ask + bid) / 2000.0))
    return out


def point(target_et):
    t = pd.Timestamp(target_et, tz=NY).tz_convert("UTC")
    h = t.floor("h")
    for hh in (h, h - pd.Timedelta(hours=1)):
        tk = [x for x in ticks(hh) if x[0] <= t]
        if tk:
            return tk[-1][1], tk[-1][0]
    return None, None


def main():
    t = pd.read_parquet(OUT / "m02_asia_fx.parquet")
    targets = set()
    for _, r in t.iterrows():
        if pd.isna(r.usdjpy_0845):
            targets.add(f"{r.date} 08:45")
        if pd.isna(r.usdjpy_prev1700) and r.usdjpy_prev_date is not None:
            targets.add(f"{r.usdjpy_prev_date} 17:00")
    # tail: last session's 17:00 never needed; spot check sample
    ok = t[t.usdjpy_0845.notna()].sample(20, random_state=7)
    checks = {f"{d} 08:45" for d in ok.date}
    allt = sorted(targets | checks)
    print("targets", len(targets), "checks", len(checks), flush=True)

    def job(x):
        try:
            m, tu = point(x); return x, m, tu
        except Exception as e:
            return x, None, str(e)[:60]
    with ThreadPoolExecutor(6) as ex:
        res = list(ex.map(job, allt))
    df = pd.DataFrame(res, columns=["target_et", "mid", "tick_utc"])
    df["role"] = ["spotcheck" if x in checks and x not in targets else "fill" for x in df.target_et]
    pts = RAW / "dukascopy_points.csv"
    if pts.exists():  # accumulate: earlier fills stay valid (each point is an exact ET target)
        old = pd.read_csv(pts)
        df = pd.concat([old[~old.target_et.isin(df.target_et)], df])
    df.sort_values("target_et").to_csv(pts, index=False)
    print(df.role.value_counts().to_dict(), "missing", int(df.mid.isna().sum()))


if __name__ == "__main__":
    main()
