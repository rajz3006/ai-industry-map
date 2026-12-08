"""Fresh keyless EDGAR submissions pull (recent + older pages) for the 21 symbols plus predecessor CIKs
(AVGO: Broadcom Ltd 0001649338, Avago 0001441634; MRVL: Marvell Technology Group 0001058057).
Keeps 8-K, 8-K/A, 6-K, 6-K/A rows filed >= 2015-10-01. <= ~6 req/s; User-Agent = SEC_EDGAR_CONTACT.
Output: store/ref/raw/edgar_submissions.json  {symbol: {ciks:[...], rows:[{form,items,filingDate,acceptanceDateTime,accessionNumber,cik}]}}"""
import json, time, requests
from common import RAW, UNIVERSE, env

UA = {"User-Agent": env()["SEC_EDGAR_CONTACT"], "Accept-Encoding": "gzip, deflate"}
PRED = {"AVGO": ["0001649338", "0001441634"], "MRVL": ["0001058057"]}
FORMS = ("8-K", "8-K/A", "6-K", "6-K/A")
S = requests.Session(); S.headers.update(UA)
n = 0


def get(u):
    global n
    for k in range(5):
        n += 1; time.sleep(0.17)
        r = S.get(u, timeout=60)
        if r.status_code == 200:
            return r.json()
        time.sleep(2 * (k + 1))
    r.raise_for_status()


def rows_of(f, cik):
    out = []
    for i in range(len(f["form"])):
        if f["filingDate"][i] >= "2015-10-01" and f["form"][i] in FORMS:
            out.append({k: f[k][i] for k in ("form", "items", "filingDate", "acceptanceDateTime", "accessionNumber")} | {"cik": cik})
    return out


def main():
    tick = get("https://www.sec.gov/files/company_tickers.json")
    m = {v["ticker"].upper(): str(v["cik_str"]).zfill(10) for v in tick.values()}
    out = {}
    for s in UNIVERSE:
        ciks = [m[s]] + PRED.get(s, [])
        rows = []
        for cik in ciks:
            d = get(f"https://data.sec.gov/submissions/CIK{cik}.json")
            rows += rows_of(d["filings"]["recent"], cik)
            for fl in d["filings"].get("files", []):
                if fl["filingTo"] >= "2015-10-01":
                    rows += rows_of(get("https://data.sec.gov/submissions/" + fl["name"]), cik)
        seen, uniq = set(), []
        for r in rows:
            if r["accessionNumber"] not in seen:
                seen.add(r["accessionNumber"]); uniq.append(r)
        out[s] = {"ciks": ciks, "rows": uniq}
        print(s, len(uniq), min(r["filingDate"] for r in uniq), max(r["filingDate"] for r in uniq), flush=True)
    json.dump(out, open(RAW / "edgar_submissions.json", "w"))
    print("requests", n)


if __name__ == "__main__":
    main()
