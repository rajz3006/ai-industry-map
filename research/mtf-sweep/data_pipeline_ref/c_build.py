"""C-01 earnings releases + C-02 8-K events + per symbol-day block table.
Inputs: store/ref/raw/edgar_submissions.json (c_edgar_pull.py), store/ref/raw/av_earnings/*.json (c_av_earnings.py).

C-01 release time R (ET):
  - US filers: 8-K (not /A) with item 2.02, acceptanceDateTime (UTC) -> ET. Filings < 12 h apart are merged (predecessor CIK duplicates).
  - Each 8-K is matched to an AV quarter whose proxy time lies within 36 h (AV pre-market = 07:00, post-market = 16:05).
    R = 8-K acceptance, except the filing-lag patterns in resolve() (then R = AV proxy). Column r_rule says which.
  - Unmatched 8-K with an unmatched AV row within 35 d -> AV misdated; 8-K kept as scheduled, AV row dropped.
  - 8-K 2.02 with no AV row within 35 d -> scheduled=False (pre-announcement / guidance / other 2.02 use).
  - AV quarters with no 8-K (ARM always; others rarely) -> R = AV proxy, source 'alphavantage'.
  - Block (per spec "<= 24 h of entry"): scheduled -> [R-24h, R+24h]; unscheduled -> [R, R+24h] (not knowable before R).
    A session D is blocked if the block interval overlaps D's entry window 09:45-15:15 ET (min with half-day close).
C-02: 8-K and 8-K/A rows with items; session D blocked if a qualifying filing was accepted in (D-7d 09:00, D 09:00] ET.
  spec_list = {1.01,1.02,2.04,4.01,4.02,5.02}; shock_only = {2.04,4.01,4.02}. ARM (6-K filer, no items): not applicable.
Outputs: c01_earnings.parquet/csv, c02_8k_events.parquet/csv, catalyst_daily.parquet (symbol x session)."""
import json, glob, os, pandas as pd, numpy as np
from common import OUT, RAW, UNIVERSE, sessions, NY

SPEC = {"1.01", "1.02", "2.04", "4.01", "4.02", "5.02"}
SHOCK = {"2.04", "4.01", "4.02"}
LISTED = {"ARM": pd.Timestamp("2023-09-14").date()}


def et(s):
    return pd.Timestamp(s).tz_convert(NY)


def sess(t):
    m = t.hour * 60 + t.minute
    return "pre" if m < 570 else ("post" if m >= 960 else "intraday")


def resolve(t8, q):
    """Release time from a matched 8-K acceptance t8 and AV row q. 8-Ks are sometimes filed hours after the wire:
    - 8-K intraday on the AV date and AV says pre-market -> wire was pre-market (EME pattern) -> AV 07:00.
    - 8-K pre-market/intraday 1-4 days after the AV date and AV says post-market (TER pattern) -> AV date 16:05.
    - 8-K pre-market the day after the AV date and AV says pre-market (AV label error) -> AV date 16:05.
    - 8-K intraday 1-4 days after the AV date and AV says pre-market (EME 2023-04 pattern) -> AV date 07:00.
    - otherwise trust the 8-K (incl. 8-K post-market while AV says pre-market: AV label error, e.g. CDNS/MSFT)."""
    rt, avd = q.av_report_time or "", pd.Timestamp(q.av_reported_date).date()
    if sess(t8) == "intraday" and t8.date() == avd and rt.startswith("pre"):
        return pd.Timestamp(f"{avd} 07:00", tz=NY), "AV pre-market 07:00 (8-K filed intraday)"
    if sess(t8) in ("pre", "intraday") and avd < t8.date() and (t8.date() - avd).days <= 4 and rt:
        if rt.startswith("post") or sess(t8) == "pre":
            return pd.Timestamp(f"{avd} 16:05", tz=NY), "AV date post-market 16:05 (8-K filed next day)"
        return pd.Timestamp(f"{avd} 07:00", tz=NY), "AV pre-market 07:00 (8-K filed next day intraday)"
    return t8, "8-K acceptance"


def av_table():
    rows = []
    for f in glob.glob(str(RAW / "av_earnings" / "*.json")):
        s = os.path.basename(f)[:-5]
        for q in json.load(open(f)).get("quarterlyEarnings", []):
            d = q.get("reportedDate")
            if not d or d < "2015-10-01":
                continue
            rt = (q.get("reportTime") or "").lower()
            hhmm = "07:00" if rt.startswith("pre") else ("16:05" if rt.startswith("post") else None)
            ts = pd.Timestamp(f"{d} {hhmm or '16:05'}", tz=NY)
            rows.append({"symbol": s, "av_reported_date": d, "av_report_time": rt or None, "av_ts": ts, "fiscal_end": q.get("fiscalDateEnding")})
    return pd.DataFrame(rows)


def main():
    E = json.load(open(RAW / "edgar_submissions.json"))
    av = av_table()
    # ---------- C-01
    rel = []
    for s in UNIVERSE:
        k = sorted([r for r in E[s]["rows"] if r["form"] == "8-K" and "2.02" in (r["items"] or "").split(",")],
                   key=lambda r: r["acceptanceDateTime"])
        merged = []
        for r in k:
            t = et(r["acceptanceDateTime"])
            if merged and (t - merged[-1]["t"]) < pd.Timedelta(hours=12):
                merged[-1]["acc"].append(r["accessionNumber"]); continue
            merged.append({"t": t, "acc": [r["accessionNumber"]], "items": r["items"], "cik": r["cik"]})
        a = av[av.symbol == s].copy()
        used, unmatched = set(), []
        for m in merged:
            cand = a[(a.av_ts - m["t"]).abs() <= pd.Timedelta(hours=36)]
            cand = cand[~cand.index.isin(used)]
            if len(cand):
                j = (cand.av_ts - m["t"]).abs().idxmin(); used.add(j); q = a.loc[j]
                R, why = resolve(m["t"], q)
                rel.append({"symbol": s, "release_ts_et": R, "scheduled": True, "source": "edgar_8k_2.02+alphavantage",
                            "edgar_accepted_et": m["t"], "av_reported_date": q.av_reported_date, "av_report_time": q.av_report_time,
                            "accession": ";".join(m["acc"]), "items": m["items"], "cik": m["cik"], "r_rule": why})
            else:
                unmatched.append(m)
        # second pass: AV row misdated by up to 35 days (e.g. AMAT 2025-11-13 vs AV 2025-12-12) -> 8-K is the
        # regular release; the AV row is dropped. Remaining unmatched 8-Ks are unscheduled (pre-announcements etc.).
        for m in unmatched:
            cand = a[((a.av_ts - m["t"]).abs() <= pd.Timedelta(days=35)) & ~a.index.isin(used)]
            if len(cand):
                j = (cand.av_ts - m["t"]).abs().idxmin(); used.add(j); q = a.loc[j]
                rel.append({"symbol": s, "release_ts_et": m["t"], "scheduled": True, "source": "edgar_8k_2.02 (AV date off)",
                            "edgar_accepted_et": m["t"], "av_reported_date": q.av_reported_date, "av_report_time": q.av_report_time,
                            "accession": ";".join(m["acc"]), "items": m["items"], "cik": m["cik"],
                            "r_rule": f"8-K; AV reportedDate {q.av_reported_date} >36h away, dropped"})
            else:
                rel.append({"symbol": s, "release_ts_et": m["t"], "scheduled": False, "source": "edgar_8k_2.02",
                            "edgar_accepted_et": m["t"], "av_reported_date": None, "av_report_time": None,
                            "accession": ";".join(m["acc"]), "items": m["items"], "cik": m["cik"],
                            "r_rule": "8-K; no AV quarter within 35 d -> unscheduled"})
        for j, q in a[~a.index.isin(used)].iterrows():
            rel.append({"symbol": s, "release_ts_et": q.av_ts, "scheduled": True, "source": "alphavantage",
                        "edgar_accepted_et": pd.NaT, "av_reported_date": q.av_reported_date, "av_report_time": q.av_report_time,
                        "accession": None, "items": None, "cik": None,
                        "r_rule": "AV only (pre 07:00 / post 16:05 proxy)" + ("" if s == "ARM" else "; no 8-K 2.02 found")})
    c1 = pd.DataFrame(rel)
    c1["release_ts_et"] = pd.to_datetime(c1.release_ts_et, utc=True).dt.tz_convert(NY)
    c1["edgar_accepted_et"] = pd.to_datetime(c1.edgar_accepted_et, utc=True).dt.tz_convert(NY)
    c1 = c1[(c1.release_ts_et >= pd.Timestamp("2015-12-01", tz=NY)) & (c1.release_ts_et <= pd.Timestamp("2026-12-31", tz=NY))]
    c1["release_date"] = c1.release_ts_et.dt.date
    c1["session"] = c1.release_ts_et.map(sess)
    c1["block_from_et"] = np.where(c1.scheduled, c1.release_ts_et - pd.Timedelta(hours=24), c1.release_ts_et)
    c1["block_from_et"] = pd.to_datetime(c1.block_from_et, utc=True).dt.tz_convert(NY)
    c1["block_to_et"] = c1.release_ts_et + pd.Timedelta(hours=24)
    c1["asof_rule"] = np.where(c1.scheduled, "scheduled: date public weeks ahead; block [R-24h,R+24h]",
                               "unscheduled: unknown before R; block [R,R+24h]")
    c1 = c1.sort_values(["symbol", "release_ts_et"]).reset_index(drop=True)
    c1.to_parquet(OUT / "c01_earnings.parquet", index=False); c1.to_csv(OUT / "c01_earnings.csv", index=False)
    print("C-01 rows", len(c1), c1.groupby("source").size().to_dict(), "unscheduled", int((~c1.scheduled).sum()),
          "sessions", c1.session.value_counts().to_dict(), "rules", c1.r_rule.str[:22].value_counts().to_dict())
    # ---------- C-02
    ev = []
    for s in UNIVERSE:
        for r in E[s]["rows"]:
            if not r["form"].startswith("8-K"):
                continue
            its = [i for i in (r["items"] or "").split(",") if i]
            ev.append({"symbol": s, "accepted_ts_et": et(r["acceptanceDateTime"]), "filing_date": r["filingDate"], "form": r["form"],
                       "items": ",".join(its), "spec_list": bool(set(its) & SPEC), "shock_only": bool(set(its) & SHOCK),
                       "spec_items_hit": ",".join(sorted(set(its) & SPEC)), "accession": r["accessionNumber"], "cik": r["cik"]})
    c2 = pd.DataFrame(ev)
    c2["accepted_ts_et"] = pd.to_datetime(c2.accepted_ts_et, utc=True).dt.tz_convert(NY)
    c2 = c2[c2.accepted_ts_et >= pd.Timestamp("2015-12-01", tz=NY)].sort_values(["symbol", "accepted_ts_et"]).reset_index(drop=True)
    c2["asof_rule"] = "known at acceptance time; blocks sessions whose 09:00 ET check falls in (t, t+7d]"
    c2.to_parquet(OUT / "c02_8k_events.parquet", index=False); c2.to_csv(OUT / "c02_8k_events.csv", index=False)
    print("C-02 rows", len(c2), "spec", int(c2.spec_list.sum()), "shock", int(c2.shock_only.sum()), "last", c2.accepted_ts_et.max())
    # ---------- per symbol-day
    ses = sessions()
    out = []
    for s in UNIVERSE:
        r1 = c1[c1.symbol == s]; r2 = c2[c2.symbol == s]
        for _, x in ses.iterrows():
            d = x.date
            listed = d >= LISTED.get(s, d)
            w0 = pd.Timestamp(f"{d} 09:45", tz=NY); w1 = pd.Timestamp(f"{d} {min('15:15', x.close)}", tz=NY)
            hit1 = r1[(r1.block_from_et < w1) & (r1.block_to_et > w0)]
            chk = pd.Timestamp(f"{d} 09:00", tz=NY)
            win = r2[(r2.accepted_ts_et > chk - pd.Timedelta(days=7)) & (r2.accepted_ts_et <= chk)]
            out.append({"symbol": s, "date": d, "listed": listed,
                        "c01_block": bool(len(hit1)) and listed,
                        "c01_release_ts_et": hit1.release_ts_et.min() if len(hit1) else pd.NaT,
                        "c01_unscheduled": bool(len(hit1) and (~hit1.scheduled).any()),
                        "c02_applicable": s != "ARM",
                        "c02_block_spec": bool(win.spec_list.any()) and listed,
                        "c02_block_shock": bool(win.shock_only.any()) and listed,
                        "c02_items_7d": ",".join(sorted({i for v in win[win.spec_list].spec_items_hit for i in v.split(",") if i}))})
    cd = pd.DataFrame(out)
    cd["c01_release_ts_et"] = pd.to_datetime(cd.c01_release_ts_et, utc=True).dt.tz_convert(NY)
    cd.to_parquet(OUT / "catalyst_daily.parquet", index=False)
    L = cd[cd.listed]
    print("symbol-days", len(L), "C-01", f"{L.c01_block.mean():.2%}", "C-02 spec", f"{L.c02_block_spec.mean():.2%}",
          "C-02 shock", f"{L.c02_block_shock.mean():.2%}")


if __name__ == "__main__":
    main()
