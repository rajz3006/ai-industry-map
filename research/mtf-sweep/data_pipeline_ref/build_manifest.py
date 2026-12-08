"""Writes store/ref/MANIFEST.md from the built tables (rows, ranges, block shares)."""
import pandas as pd, time
from pathlib import Path
from common import OUT

def pct(x): return f"{100 * x:.2f}%"

m1 = pd.read_parquet(OUT / "m01_vix_regime.parquet")
m2 = pd.read_parquet(OUT / "m02_asia_fx.parquet")
ev = pd.read_csv(OUT / "m03_events.csv")
m3 = pd.read_parquet(OUT / "m03_blackout_daily.parquet")
c1 = pd.read_parquet(OUT / "c01_earnings.parquet")
c2 = pd.read_parquet(OUT / "c02_8k_events.parquet")
cd = pd.read_parquet(OUT / "catalyst_daily.parquet")
L = cd[cd.listed]; LUS = L[L.c02_applicable]
n = len(m1)
nb = sum(1 for _ in (OUT / "news_backup").glob("*"))
nbsize = sum(p.stat().st_size for p in (OUT / "news_backup").rglob("*") if p.is_file()) / 1e6
rc = m1.regime.value_counts()
ev_counts = ev.event.value_counts().to_dict()
c2_items = c2.assign(i=c2.spec_items_hit.str.split(",")).explode("i").query("i != ''").i.value_counts().to_dict()
rule_counts = c1.r_rule.value_counts().to_dict()

md = f"""# store/ref — reference tables for MTF Sweep V1.1 (Agent F, Phase 1.B)

Built {time.strftime('%Y-%m-%d %H:%M')} by `research/mtf-sweep/data_pipeline_ref/`. Session calendar: Alpaca `/v2/calendar`
(`raw/nyse_calendar.parquet`), {n} NYSE sessions 2016-01-04 → 2026-12-08, {int(m3.half_day.sum())} half-days.
All timestamps are America/New_York unless the column name says `_utc`.

**Run order** (venv `research/mtf-sweep/.venv`, cwd `data_pipeline_ref/`):
`m01_vix.py` → `m02_asia_fx.py` → `m02_fill_dukascopy.py` → `m02_asia_fx.py` → `m03_events.py` →
`c_edgar_pull.py` → `c_av_earnings.py` → `c_build.py` → `build_manifest.py`. Raw downloads are cached in `raw/`, so re-runs are offline
except where a cache file is missing.

## Headline counts (share of the {n} sessions, or of listed symbol-days)

| Measure | Count | Share |
|---|---|---|
| M-01 red (VIX/VIX3M > 1.00) | {rc.get('red', 0)} | {pct(rc.get('red', 0) / n)} |
| M-01 yellow (0.95–1.00) | {rc.get('yellow', 0)} | {pct(rc.get('yellow', 0) / n)} |
| M-01 green (< 0.95) | {rc.get('green', 0)} | {pct(rc.get('green', 0) / n)} |
| M-02 flag ((N225 or KS11 < −1.5%) and USDJPY < −0.8%) | {int(m2.flag.sum())} | {pct(m2.flag.mean())} |
| M-02 Asia leg alone (N225 or KS11 < −1.5%) | {int(((m2.n225_ret < -0.015) | (m2.ks11_ret < -0.015)).sum())} | {pct(((m2.n225_ret < -0.015) | (m2.ks11_ret < -0.015)).mean())} |
| M-02 FX leg alone (USDJPY < −0.8%) | {int((m2.usdjpy_ret < -0.008).sum())} | {pct((m2.usdjpy_ret < -0.008).mean())} |
| M-03 sessions with any event | {int((m3.n_events > 0).sum())} | {pct((m3.n_events > 0).mean())} |
| M-03 blackout overlaps 09:45–15:15 entry window | {int(m3.entry_window_blackout.sum())} | {pct(m3.entry_window_blackout.mean())} |
| M-03 half-days (full block) | {int(m3.half_day.sum())} | {pct(m3.half_day.mean())} |
| C-01 blocked symbol-days (of {len(L)} listed) | {int(L.c01_block.sum())} | {pct(L.c01_block.mean())} |
| C-01 of which from unscheduled 2.02 | {int(L.c01_unscheduled.sum())} | {pct(L.c01_unscheduled.mean())} |
| C-02 spec list {{1.01,1.02,2.04,4.01,4.02,5.02}} (of {len(L)}) | {int(L.c02_block_spec.sum())} | {pct(L.c02_block_spec.mean())} |
| C-02 shock only {{2.04,4.01,4.02}} (of {len(L)}) | {int(L.c02_block_shock.sum())} | {pct(L.c02_block_shock.mean())} |
| C-01 or C-02 spec | {int((L.c01_block | L.c02_block_spec).sum())} | {pct((L.c01_block | L.c02_block_spec).mean())} |
| C-01 or C-02 shock | {int((L.c01_block | L.c02_block_shock).sum())} | {pct((L.c01_block | L.c02_block_shock).mean())} |

Symbol-days: 21 symbols × sessions, ARM counted from its listing on 2023-09-14. ARM has no C-02 (6-K filer), so ARM days count as not blocked by C-02.

## Tables

### m01_vix_regime.parquet / .csv — M-01
- Rows {n}, {m1.date.min()} → {m1.date.max()}. Columns: `date, asof_close_date, vix_prev, vix3m_prev, ratio, regime, source, asof_rule`.
- Source: CBOE `VIX_History.csv`, `VIX3M_History.csv` (raw copies in `raw/`). yfinance `^VIX`/`^VIX3M` only as cross-check.
- Lookahead rule: values are the last CBOE close strictly before D (D−1 close). The D open is not used.
- Regime: green < 0.95, yellow 0.95–1.00 (inclusive), red > 1.00.
- Known gaps: none. Cross-check vs yfinance: VIX differs > 0.05 on 5 days (largest 2026-02-06: CBOE 17.76 vs yfinance 20.37); VIX3M on 2 days. CBOE kept as the official value.

### m02_asia_fx.parquet / .csv — M-02
- Rows {len(m2)}, {m2.date.min()} → {m2.date.max()}. Columns: `n225_close/_prev_date/_ret, ks11_*, usdjpy_0845, usdjpy_prev1700, usdjpy_ret, usdjpy_src, *_bar_end_utc, asia_signal_available, fx_signal_available, flag`.
- Sources: yfinance `^N225`, `^KS11` daily closes (`raw/yf_*.csv`). USD/JPY: HistData.com free M1 bid bars (`raw/histdata/`, 2015-01 → 2026-11-13) plus Dukascopy tick mid for holes (`raw/dukascopy/`, `raw/dukascopy_points.csv`).
- Lookahead rule: Asia leg = local close on calendar date D vs the previous local close (cash closes 01:00–02:30 ET, before 08:45 ET). FX leg = last price at or before 08:45 ET on D vs last price at or before 17:00 ET on the previous US session.
- HistData timestamps: documented as fixed EST, but they follow New York time with DST. A 20-day check against Dukascopy confirmed this (fixed-EST reading was off by up to 0.13% in summer). After the fix: median |diff| 0.002%, max 0.065% (bid vs mid and tick timing).
- Dukascopy fills: {int((m2.usdjpy_src != 'histdata->histdata').sum())} sessions use at least one Dukascopy point: a HistData hole in Feb–Jul 2023 mornings, 4 single days (2020-11-30, 2020-12-01, 2024-10-23, 2024-11-01), and every day after 2026-11-13. Dukascopy was too slow for the full range (~0.1 file/s with 503/429 errors).
- Known gaps: Asia leg missing on {int((~m2.asia_signal_available).sum())} sessions (Golden Week, New Year, Chuseok etc. when both markets are closed); there the flag is False ("no signal"). 2026-12-08: yfinance had no Asia bar yet at build time, so re-run on a later day. If only one Asia market is open, its value alone decides the Asia leg.
- Rule reading: (N225 < −1.5% OR KS11 < −1.5%) AND USDJPY < −0.8% (lead default Q2). Thresholds are strict (<).

### m03_events.csv — M-03 calendar
- Rows {len(ev)}, {ev.date.min()} → {ev.date.max()}. Columns: `date, time_et, event, source`. Counts: {ev_counts}.
- FOMC decisions + minutes at 14:00 ET: federalreserve.gov `fomchistorical2016..2020.htm` and `fomccalendars.htm` (2021+). The cancelled 2020-03-17/18 meeting is excluded.
  Hand rows: 2020-03-03 10:00 (emergency cut), 2020-03-15 17:00 (Sunday, non-trading day), 2020-03-23 08:00 (unscheduled statement).
- CPI, PPI, NFP at 08:30 ET: release dates from the BLS news-release archive index pages (`bls.gov/bls/news-release/{{cpi,ppi,empsit}}.htm`, where the archive file names hold MMDDYYYY). bls.gov returns 403 to scripts, so the latest 2026 and 2024 Wayback Machine snapshots are used (union of both). FRED/ALFRED timed out from this machine.
- PCE (Personal Income and Outlays): bea.gov news archive (title search "outlays"), time from the page. 11 releases were at 10:00 ET (combined with GDP or holiday weeks). 4 archive times were noise (00:00, 09:43, 09:54) and are set to 08:30.
- Verified sample: CPI 2016-01-20, 2022-06-10, 2022-07-13, 2025-10-24 (shutdown-delayed); NFP 2016-01-08, 2020-04-03, 2025-11-20; PPI 2018-01-11; FOMC 2016-12-14, 2017-02-01, 2019-01-30, 2024-09-18, 2025-12-10; minutes 2016-11-23. 2025 counts are lower because the Oct–Nov 2025 shutdown cancelled or merged releases.
- Lookahead rule: all are scheduled, published in advance. The unscheduled 2020 FOMC actions are not knowable in advance: the engine should apply only their post-T part if strict.
- Known gaps: 2019-02-19 PCE date comes from BEA archive metadata and could not be checked against a second source. Events after 2026-12-08 are partial (for example the 2026-12-09 FOMC decision is listed, but later CPI dates are not).

### m03_blackout_daily.parquet / .csv — M-03 per session
- Rows {len(m3)}. Columns: `date, events, blackout_windows_et ([T−15m, T+30m]), n_events, rth_blackout, entry_window_blackout (overlaps 09:45–min(15:15, close)), half_day, session_close_et, full_day_block (= half_day)`.
- Only FOMC 14:00 events (and 10:00 PCE on {int(((ev.event == 'PCE') & (ev.time_et == '10:00')).sum())} days, plus 2020-03-03) fall in the entry window. 08:30 prints end their blackout at 09:00.

### c01_earnings.parquet / .csv — C-01
- Rows {len(c1)} (release_ts {c1.release_ts_et.min()} → {c1.release_ts_et.max()}). Columns: `symbol, release_ts_et, release_date, session (pre/intraday/post), scheduled, source, edgar_accepted_et, av_reported_date, av_report_time, accession, items, cik, r_rule, block_from_et, block_to_et, asof_rule`.
- Sources: EDGAR submissions (`raw/edgar_submissions.json`, keyless, 40 requests, refreshed to {c2.accepted_ts_et.max().date()}; predecessor CIKs AVGO 0001649338 + 0001441634, MRVL 0001058057). Alpha Vantage EARNINGS for all 21 (`raw/av_earnings/`; 21 calls today, under the 25/day limit).
- Release time rule (`r_rule`): {rule_counts}.
  The 8-K acceptance time is used unless the 8-K was clearly filed after the wire. EME files intraday after a 07:00 release, and TER files next morning after a 16:05 release. In those cases the AV time is used (07:00 pre-market or 16:05 post-market proxy).
  When AV says pre-market but the 8-K is after 16:00 on the same day (CDNS, MSFT, QCOM, MRVL), the 8-K wins because AV mislabels it.
- Scheduled flag: an 8-K 2.02 without an AV quarter within 36 h (or a misdated AV row within 35 d) is unscheduled ({int((~c1.scheduled).sum())} rows: pre-announcements such as AAPL 2019-01-02, NVDA 2019-01-28, AMD 2022-10-06, and MRVL 2.02s filed with M&A news).
- Lookahead / block: scheduled → [R−24h, R+24h], since dates are public weeks ahead (using the actual R is a mild look-ahead on the exact minute). Unscheduled → [R, R+24h]. A session is blocked if the interval overlaps its 09:45–15:15 entry window.
- Known gaps: ARM uses AV only (6-K filer) with a proxy time. AMAT 2024-05-16 and LRCX 2016-04-20 releases come from AV only, because the filers tagged their earnings 8-K as item 2.01. No forward (future) dates; AVGO reports after the end of the range.

### c02_8k_events.parquet / .csv — C-02
- Rows {len(c2)} 8-K and 8-K/A filings ({c2.accepted_ts_et.min().date()} → {c2.accepted_ts_et.max().date()}). Columns: `symbol, accepted_ts_et, filing_date, form, items, spec_list, shock_only, spec_items_hit, accession, cik, asof_rule`.
- Spec-list item hits: {c2_items}. Filings with spec_list: {int(c2.spec_list.sum())}; shock_only: {int(c2.shock_only.sum())}.
- Lookahead rule: known at `accepted_ts_et` (not filingDate, which rolls to the next day after 17:30). Session D is blocked if a qualifying filing was accepted in (D−7d 09:00, D 09:00].
- Known gaps: ARM has no 8-K (6-K, no item codes), so C-02 is not applicable to ARM. The news/FinBERT part of C-02 is not built (no point-in-time news before 2020-12).

### catalyst_daily.parquet — C-01 + C-02 per symbol-day
- Rows {len(cd)} (21 × {n}). Columns: `symbol, date, listed, c01_block, c01_release_ts_et, c01_unscheduled, c02_applicable, c02_block_spec, c02_block_shock, c02_items_7d`.

### news_backup/ — copy of the cached Alpaca/Benzinga news
- Read-only copy of `ai-industry-map/research/trading-backtests/data/news/` ({nb} files, {nbsize:.0f} MB). SHA-1 of every file matched the source after the copy. The source cannot be re-downloaded (the Alpaca news API now starts 2026-04-29).

## Items for the lead
1. C-01 window: symmetric ±24 h for scheduled releases (blocks the reaction day). Spec wording ("within ≤24 h") also allows a pre-only reading.
2. C-02 spec list blocks {pct(L.c02_block_spec.mean())} of symbol-days, mostly from 5.02. Shock-only blocks {pct(L.c02_block_shock.mean())} (only {int(c2.shock_only.sum())} filings in 11 years), so it is close to a no-op.
3. M-03: only about {pct(m3.entry_window_blackout.mean())} of sessions have an intraday blackout. Decide whether 08:30 print days should also be gap-filtered.
4. M-02 is rare ({int(m2.flag.sum())} days). Without the FX leg, the Asia leg alone fires on {pct(((m2.n225_ret < -0.015) | (m2.ks11_ret < -0.015)).mean())} of sessions.
"""
(OUT / "MANIFEST.md").write_text(md)
print(md[:3000])
