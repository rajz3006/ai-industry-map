"""Shared paths, Alpaca HTTP client with a thread-safe rate limiter and retries."""
from __future__ import annotations

import re
import threading
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent          # research/mtf-sweep
STORE = ROOT / "store"
RAW = STORE / "raw"
ENV = Path("/Users/Rajz/Documents/My_Codebase/ai-industry-map/.env.local")

STOCKS = "META MSFT AAPL NVDA AVGO AMD ARM QCOM MRVL MPWR AMAT LRCX TER CDNS ANET CSCO TEL PWR EME TT CMI".split()
ETFS = ["QQQ", "IEF", "SPY"]
SYMBOLS = STOCKS + ETFS
M5_FIRST = "2016-01-04"
DAILY_FIRST = "2015-01-01"


def _env() -> dict:
    d = {}
    for line in ENV.read_text().splitlines():
        m = re.match(r"^([A-Z_]+)=(.*)$", line.strip())
        if m:
            d[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    return d


class RateLimiter:
    """Sliding window: at most `per_min` calls in any 60 s, shared by all threads."""

    def __init__(self, per_min: int = 180):
        self.per_min = per_min
        self.calls: list[float] = []
        self.lock = threading.Lock()

    def wait(self):
        while True:
            with self.lock:
                now = time.monotonic()
                self.calls = [t for t in self.calls if now - t < 60]
                if len(self.calls) < self.per_min:
                    self.calls.append(now)
                    return
                sleep = 60 - (now - self.calls[0]) + 0.05
            time.sleep(sleep)


class Alpaca:
    def __init__(self, per_min: int = 180):
        e = _env()
        self.base = (e.get("ALPACA_DATA_BASE_URL") or "https://data.alpaca.markets").rstrip("/")
        self.headers = {"APCA-API-KEY-ID": e["ALPACA_API_KEY"], "APCA-API-SECRET-KEY": e["ALPACA_SECRET_KEY"]}
        self.rl = RateLimiter(per_min)
        self.local = threading.local()
        self.n_requests = 0

    def _session(self) -> requests.Session:
        s = getattr(self.local, "s", None)
        if s is None:
            s = self.local.s = requests.Session()
            s.headers.update(self.headers)
        return s

    def get(self, path: str, **params) -> dict:
        for attempt in range(8):
            self.rl.wait()
            self.n_requests += 1
            try:
                r = self._session().get(f"{self.base}{path}", params=params, timeout=90)
            except requests.RequestException as ex:
                time.sleep(min(60, 2 ** attempt)); last = str(ex); continue
            if r.status_code == 200:
                return r.json()
            last = f"HTTP {r.status_code}: {r.text[:200]}"
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(min(60, 3 * 2 ** attempt)); continue
            raise RuntimeError(f"{path} {params.get('start')}..{params.get('end')}: {last}")
        raise RuntimeError(f"{path}: gave up after retries: {last}")

    def bars(self, sym: str, timeframe: str, start: str, end: str, adjustment: str, feed: str = "sip") -> list[dict]:
        out, tok = [], None
        while True:
            p = dict(timeframe=timeframe, start=start, end=end, feed=feed, adjustment=adjustment, limit=10000)
            if tok:
                p["page_token"] = tok
            j = self.get(f"/v2/stocks/{sym}/bars", **p)
            out += j.get("bars") or []
            tok = j.get("next_page_token")
            if not tok:
                return out
