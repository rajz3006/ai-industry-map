"""M-03: macro event calendar 2016-2026 + per-day blackout table.
Sources (all fetched by this script, raw copies in store/ref/raw/m03/):
- FOMC decisions + minutes: federalreserve.gov fomchistorical{2016..2020}.htm and fomccalendars.htm (2021+). 14:00 ET.
  Unscheduled actions added by hand (2020-03-03 10:00, 2020-03-15 Sun 17:00, 2020-03-23 08:00).
- CPI, PPI, Employment Situation (NFP): release dates from the BLS news-release archive index pages
  (bls.gov/bls/news-release/{cpi,ppi,empsit}.htm; archive file names carry MMDDYYYY). bls.gov returns 403 to scripts,
  so the latest Wayback Machine snapshot of each index page is used. 08:30 ET.
- PCE (Personal Income and Outlays): bea.gov news archive (title search); time from the page <time datetime>.
Events are scheduled and published in advance -> lookahead-safe to know the date/time on D.
Outputs: store/ref/m03_events.csv (date,time_et,event,source), store/ref/m03_blackout_daily.parquet (+csv)."""
import gzip, re, time, requests, pandas as pd
from datetime import datetime, date, time as dtime, timedelta
from bs4 import BeautifulSoup
from common import OUT, RAW, sessions

R = RAW / "m03"; R.mkdir(exist_ok=True)
S = requests.Session(); S.headers["User-Agent"] = "Mozilla/5.0 (Macintosh) research-backtest"
MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


def fetch(url, name, tries=4):
    p = R / name
    if p.exists():
        return p.read_text(errors="replace")
    for k in range(tries):
        try:
            r = S.get(url, timeout=120)
            if r.status_code == 200:
                b = r.content
                if b[:2] == b"\x1f\x8b":
                    b = gzip.decompress(b)
                t = b.decode("utf-8", errors="replace"); p.write_text(t); return t
        except Exception as e:
            print("retry", url, e)
        time.sleep(5 * (k + 1))
    raise RuntimeError("fetch failed " + url)


def mon(s):
    return MONTHS[s.strip().lower()[:3]]


def fomc():
    rows = []
    for y in range(2016, 2021):
        txt = BeautifulSoup(fetch(f"https://www.federalreserve.gov/monetarypolicy/fomchistorical{y}.htm", f"fomc_{y}.htm"), "lxml").get_text("\n")
        lines = [l.strip() for l in txt.split("\n") if l.strip()]
        for i, l in enumerate(lines):
            m = re.match(r"^([A-Za-z/]+)\s+(\d+)(?:-(\w+\s+)?(\d+))?\s*(\((unscheduled|cancelled)\))?\s*Meeting - (\d{4})$", l)
            if not m:
                continue
            m1, d1, m2, d2, _, kind, yy = m.groups()
            if kind:  # unscheduled / cancelled -> hand rows below
                continue
            month = mon(m2) if m2 else mon(m1.split("/")[-1])  # "Jan/Feb 31-1" -> Feb 1
            dd = date(int(yy), month, int(d2 or d1))
            rows.append((dd, "14:00", "FOMC_DECISION", f"federalreserve.gov fomchistorical{y}"))
            for l2 in lines[i + 1:i + 40]:
                if "Meeting -" in l2:
                    break
                mm = re.search(r"Minutes.*Released (\w+ \d{1,2}, \d{4})", l2)
                if mm:
                    rows.append((datetime.strptime(mm.group(1), "%B %d, %Y").date(), "14:00", "FOMC_MINUTES", f"federalreserve.gov fomchistorical{y}"))
                    break
    soup = BeautifulSoup(fetch("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm", "fomccalendars.htm"), "lxml")
    for panel in soup.select("div.panel"):
        h = panel.find(["h4", "h5", "h3", "div"], string=re.compile(r"\d{4} FOMC Meetings"))
        head = panel.get_text(" ", strip=True)
        my = re.search(r"(\d{4}) FOMC Meetings", head)
        if not my:
            continue
        yy = int(my.group(1))
        if yy < 2021:
            continue
        for mt in panel.select("div.fomc-meeting"):
            mo = mt.select_one(".fomc-meeting__month"); da = mt.select_one(".fomc-meeting__date")
            if not mo or not da:
                continue
            mtxt, dtxt = mo.get_text(" ", strip=True), da.get_text(" ", strip=True)
            if re.search(r"notation|unscheduled|cancel", dtxt, re.I):
                continue
            dm = re.match(r"(\d+)(?:-(\d+))?", dtxt)
            if not dm:
                continue
            month = mon(mtxt.split("/")[-1])
            dd = date(yy, month, int(dm.group(2) or dm.group(1)))
            rows.append((dd, "14:00", "FOMC_DECISION", "federalreserve.gov fomccalendars"))
            rm = re.search(r"Released (\w+ \d{1,2}, \d{4})", mt.get_text(" ", strip=True))
            if rm:
                rows.append((datetime.strptime(rm.group(1), "%B %d, %Y").date(), "14:00", "FOMC_MINUTES", "federalreserve.gov fomccalendars"))
    hand = [(date(2020, 3, 3), "10:00", "FOMC_UNSCHEDULED", "hand: emergency 50bp cut statement 10:00 ET"),
            (date(2020, 3, 15), "17:00", "FOMC_UNSCHEDULED", "hand: Sunday emergency cut statement ~17:00 ET (non-trading day)"),
            (date(2020, 3, 23), "08:00", "FOMC_UNSCHEDULED", "hand: unscheduled statement 08:00 ET (open-ended QE)")]
    return rows + hand


def bls(code, event):
    base = f"https://www.bls.gov/bls/news-release/{code}.htm"
    dates = set()
    for snap in ("2026", "2024"):  # latest snapshot + an older one as a union (older pages may list more PDF-era links)
        try:
            t = fetch(f"https://web.archive.org/web/{snap}id_/{base}", f"bls_{code}_{snap}.htm")
        except Exception as e:
            print("wayback failed", code, snap, e); continue
        for mmdd, yyyy in re.findall(rf"archives/{code}_(\d{{4}})(\d{{4}})\.(?:htm|pdf)", t):
            d = date(int(yyyy), int(mmdd[:2]), int(mmdd[2:]))
            if date(2016, 1, 1) <= d <= date(2026, 12, 31):
                dates.add(d)
    return [(d, "08:30", event, f"bls.gov news-release archive index ({code}) via web.archive.org") for d in sorted(dates)]


def bea_pce():
    rows = []
    for page in range(0, 30):
        t = fetch(f"https://www.bea.gov/news/archive?title=outlays&page={page}", f"bea_outlays_{page}.htm")
        soup = BeautifulSoup(t, "lxml")
        items = soup.select("time[datetime]")
        found = 0
        for tm in items:
            # nearest title link before/after the time tag
            row = tm.find_parent(["tr", "li", "article", "div"])
            a = row.find("a", href=re.compile(r"/news/\d{4}/")) if row else None
            title = a.get_text(" ", strip=True) if a else ""
            if not re.search(r"outlays", title, re.I) or re.search(r"state|county|metro", title, re.I):
                continue
            dt = datetime.fromisoformat(tm["datetime"])
            found += 1
            hm, src = dt.strftime("%H:%M"), f"bea.gov news archive: {title}"
            if hm not in ("08:30", "10:00"):  # BEA archive metadata noise (00:00, 09:43, 09:54): official PIO time is 08:30
                src += f" [archive time {hm} set to 08:30]"; hm = "08:30"
            rows.append((dt.date(), hm, "PCE", src))
        if not items or min(datetime.fromisoformat(x["datetime"]).year for x in items) < 2016:
            break
    return rows


def main():
    ev = fomc() + bls("cpi", "CPI") + bls("ppi", "PPI") + bls("empsit", "NFP") + bea_pce()
    df = pd.DataFrame(ev, columns=["date", "time_et", "event", "source"]).drop_duplicates(["date", "time_et", "event"])
    df = df[(df.date >= date(2016, 1, 1)) & (df.date <= date(2026, 12, 31))].sort_values(["date", "time_et"]).reset_index(drop=True)
    df.to_csv(OUT / "m03_events.csv", index=False)
    print(df.groupby([pd.to_datetime(df.date).dt.year, "event"]).size().unstack(fill_value=0).to_string())
    print("times:", df.groupby("event").time_et.value_counts().to_dict())
    # per-day blackout table
    ses = sessions()
    by = df.groupby("date")
    out = []
    for _, s in ses.iterrows():
        d = s.date
        evs = by.get_group(d) if d in by.groups else df.iloc[0:0]
        wins, names = [], []
        for _, e in evs.iterrows():
            t = datetime.combine(d, dtime.fromisoformat(e.time_et))
            wins.append(((t - timedelta(minutes=15)).strftime("%H:%M"), (t + timedelta(minutes=30)).strftime("%H:%M")))
            names.append(f"{e.event}@{e.time_et}")
        o, c = s.open, s.close
        intraday = [w for w in wins if w[1] > o and w[0] < c]                 # overlaps RTH
        entry = [w for w in wins if w[1] > "09:45" and w[0] < min("15:15", c)]        # overlaps 09:45-15:15 entry window
        out.append({"date": d, "events": ";".join(names), "blackout_windows_et": ";".join(f"{a}-{b}" for a, b in wins),
                    "n_events": len(wins), "rth_blackout": bool(intraday), "entry_window_blackout": bool(entry),
                    "half_day": bool(s.half_day), "session_close_et": c,
                    "full_day_block": bool(s.half_day)})
    t = pd.DataFrame(out)
    t["asof_rule"] = "scheduled calendar, known in advance; windows [T-15m, T+30m] ET"
    t.to_parquet(OUT / "m03_blackout_daily.parquet", index=False); t.to_csv(OUT / "m03_blackout_daily.csv", index=False)
    print("days", len(t), "with any event", int((t.n_events > 0).sum()), "rth blackout", int(t.rth_blackout.sum()),
          "entry-window blackout", int(t.entry_window_blackout.sum()), "half days", int(t.half_day.sum()))


if __name__ == "__main__":
    main()
