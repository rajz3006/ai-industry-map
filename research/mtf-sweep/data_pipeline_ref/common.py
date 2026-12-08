"""Shared helpers for the reference-data pipeline (Agent F, Phase 1.B)."""
import os, re, json, time
from pathlib import Path
from zoneinfo import ZoneInfo
import requests
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent          # research/mtf-sweep
OUT = ROOT / "store" / "ref"
RAW = OUT / "raw"
OUT.mkdir(parents=True, exist_ok=True); RAW.mkdir(parents=True, exist_ok=True)
ENV_PATH = "/Users/Rajz/Documents/My_Codebase/ai-industry-map/.env.local"
NY = ZoneInfo("America/New_York")
START, END = "2016-01-01", "2026-12-08"
UNIVERSE = "META MSFT AAPL NVDA AVGO AMD ARM QCOM MRVL MPWR AMAT LRCX TER CDNS ANET CSCO TEL PWR EME TT CMI".split()


def env():
    d = {}
    for line in open(ENV_PATH):
        m = re.match(r'^([A-Z_]+)=(.*)$', line.strip())
        if m:
            d[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    return d


def trading_calendar():
    """NYSE sessions 2016-01-01..2026-12-31 from Alpaca /v2/calendar (cached). Columns: date, open, close, half_day."""
    p = RAW / "nyse_calendar.parquet"
    if p.exists():
        return pd.read_parquet(p)
    e = env()
    h = {"APCA-API-KEY-ID": e["ALPACA_API_KEY"], "APCA-API-SECRET-KEY": e["ALPACA_SECRET_KEY"]}
    r = requests.get("https://paper-api.alpaca.markets/v2/calendar", headers=h,
                     params={"start": "2015-12-01", "end": "2026-12-31"}, timeout=60)
    r.raise_for_status()
    df = pd.DataFrame(r.json())[["date", "open", "close"]]
    df["date"] = pd.to_datetime(df["date"]).dt.date
    df["half_day"] = df["close"] < "16:00"
    df.to_parquet(p, index=False)
    return df


def sessions(start=START, end=END):
    c = trading_calendar()
    s, e = pd.Timestamp(start).date(), pd.Timestamp(end).date()
    return c[(c.date >= s) & (c.date <= e)].reset_index(drop=True)
