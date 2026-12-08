"""Alpha Vantage EARNINGS (quarterly reportedDate + reportTime) for the 21 symbols.
Seeds store/ref/raw/av_earnings/ with the 7 cached files from the main repo (read-only copy), then fetches the
missing ones (+ ARM refresh). Free tier ~25 req/day: stops cleanly on a rate-limit message; re-run later to resume."""
import json, shutil, time, requests
from pathlib import Path
from common import RAW, UNIVERSE, env

AV = RAW / "av_earnings"; AV.mkdir(exist_ok=True)
CACHE = Path("/Users/Rajz/Documents/My_Codebase/ai-industry-map/research/trading-backtests/data/earnings")
REFRESH = {"ARM", "AAPL", "NVDA", "AVGO", "AMD", "CDNS", "CSCO"}  # main-repo cache is stale (ends 2026-07..10)


def main():
    key = env()["ALPHA_VANTAGE_API_KEY"]
    for s in UNIVERSE:
        dst = AV / f"{s}.json"
        if not dst.exists() and (CACHE / f"{s}.json").exists():
            shutil.copy2(CACHE / f"{s}.json", dst)
            (AV / f"{s}.source").write_text("copied from main-repo cache research/trading-backtests/data/earnings\n")
    todo = [s for s in UNIVERSE if not (AV / f"{s}.json").exists()] + [s for s in REFRESH if not (AV / f"{s}.refreshed").exists()]
    print("to fetch:", todo)
    for s in todo:
        r = requests.get("https://www.alphavantage.co/query", params={"function": "EARNINGS", "symbol": s, "apikey": key}, timeout=60)
        j = r.json()
        if "quarterlyEarnings" not in j:
            msg = (j.get("Information") or j.get("Note") or j.get("Error Message") or str(j))[:160]
            print("STOP at", s, "->", msg); break
        (AV / f"{s}.json").write_text(json.dumps(j))
        (AV / f"{s}.source").write_text(f"alphavantage EARNINGS fetched {time.strftime('%Y-%m-%d %H:%M')}\n")
        if s in REFRESH:
            (AV / f"{s}.refreshed").write_text("1")
        print(s, len(j["quarterlyEarnings"]), j["quarterlyEarnings"][0].get("reportedDate"), flush=True)
        time.sleep(1.5)
    print("have:", sorted(p.stem for p in AV.glob("*.json")))


if __name__ == "__main__":
    main()
