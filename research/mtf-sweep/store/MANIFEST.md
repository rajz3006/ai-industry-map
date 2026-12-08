# MTF sweep data store — MANIFEST

Built by `python -m data_pipeline.build_store` (SIP, also builds daily, splits, div_factors) and
`python -m data_pipeline.build_store --feed iex`, from `store/raw/` (fetched by `python -m data_pipeline.fetch_bars`
and `python -m data_pipeline.fetch_bars --feed iex`). Checks: `python -m data_pipeline.checks` → `CHECKS.md`.
Source: Alpaca market data, free plan. Calendar: port of `src/lib/sweep/calendar.ts` (`data_pipeline/nyse_calendar.py`).
`store/ref/` belongs to the macro/catalyst agent and has its own MANIFEST.

## Files

- `m5/{SYM}.parquet` — SIP (`feed=sip`, `adjustment=raw`). One row per bar of the full 5-min RTH grid of every NYSE
  session from the symbol's first session to the last fetched session. 78 bars on a normal day, 42 on a half-day
  (last bar 12:55; late prints after 13:00 are dropped). `ts` = bar start, tz America/New_York. `session` = session date.
  `bar_idx` 0 = 09:30 bar.
  - `has_trade` = False → Alpaca had no bar (no trade in the 5 min). OHLC/vwap are NaN there, volume 0. Not forward-filled.
  - `close_ffill` = last traded adjusted close carried forward (also across sessions). For breadth only, never a fill price.
  - `open high low close vwap volume` = split-adjusted (local factors, float64). `*_raw` = as traded. `split_factor` = price divisor.
- `m5_iex/{SYM}.parquet` — IEX (`feed=iex`, `adjustment=raw`), identical grid, columns and split / spin-off handling.
  Alpaca IEX history starts **2020-07-27** (nothing earlier for any symbol; ARM from 2023-09-14). IEX volume is IEX's own
  prints only (a few % of consolidated); compare IEX only with IEX baselines (spec V1.5 §5.1).
  Alpaca IEX history holes (re-fetch gives the same): 2025-03-10 no bars for any symbol; 2024-12-23 partial for all
  (about 11 bars, ends 10:20 ET); 2021-10-25 no bars for ANET, TEL, PWR, TT, CMI. Treat these as no-data sessions
  in the Stage 2 audit. IEX `has_trade` is low for thin names (EME 50%, MPWR 65%, CMI 78%, IEF 84% of bars).
- `daily/{SYM}.parquet` — 1Day SIP from a 2015-01-01 request (SIP history starts 2016-01-04). Raw and locally
  split-adjusted OHLCV, plus `close_alpaca_split` (Alpaca adjustment=split, rounded) and `close_divadj` (Alpaca adjustment=all).
  Daily volume is the full consolidated day volume (includes pre/post market), not RTH only.
- `div_factors.parquet` — one row per symbol and SIP daily session: `factor` (back-adjust multiplier: split-adjusted
  price × factor = split + dividend adjusted; volume unchanged), `alpaca_factor` (raw ratio close_divadj/close_alpaca_split,
  normalised; has rounding noise), `is_ex_date`, `cash_dividend` (corporate-actions $/share, as traded), `implied_dividend`
  (from the factor step × prior raw close), `source`. Apply the same session factor to daily and 5-min bars of that session.
  Summary per symbol: `div_factors_summary.parquet` and the table below.
- `session_volume.parquet` / `session_volume_iex.parquet` — per symbol and session, 5-min volume by segment: `pre`
  (04:00–09:25 bar starts), `rth` (the grid), `close_bar` (the bar that starts at the close, 16:00 or 13:00: holds the
  closing-auction print, often 20–25% of the day for SIP mega caps), `post`, and `all_5m`. Split-adjusted and `_raw`.
  The RTH grid does NOT contain the closing auction; the 09:30 bar does contain the opening auction (SIP).
- `splits.parquet` — split events used, for both feeds. Source: Alpaca `/v1/corporate-actions`, cross-checked with step
  changes of raw/split daily closes (`in_corporate_actions`, `in_daily_bars`, `agree`, `adjust_volume`, `kind`).
- `raw/` — downloaded data as received: `m5/` and `m5_iex/` per symbol per year (all bars of trading days, 04:00–20:00),
  `daily/`, `corporate_actions.parquet`, `cash_dividends.parquet`, `.through` resume markers, `_stats_*.json`.

## Adjustment policy

- Split: back-adjusted locally. factor(d) = product of ratios (new/old) of splits with ex_date > d. price/factor,
  volume×factor. Back-adjusting uses future split events, but only as a scale; ratios, returns, ATR multiples and
  relative-volume ratios are identical to point-in-time values, so no rule sees lookahead. Raw columns are kept.
- Spin-off coded as a split by Alpaca corporate actions (TT 2020-03-02, 1000:1289, Ingersoll Rand Industrial
  spin-off): prices are adjusted by 1.289 for continuity (the raw close fell 22% that day), volume is not (the share
  count did not change). Alpaca's own `adjustment=split` bars use 1.137 there; `close_alpaca_split` keeps that value.
- Dividends: the bar files are not dividend-adjusted. Use `div_factors.parquet` (V1.5 §5.1): multiply OHLC/vwap of
  session d (daily and 5-min) by factor(d). Like splits, this is a back-adjustment (scale only).
  The factor comes from Alpaca's adjustment=all / adjustment=split daily closes, cleaned into a step function that
  changes only on ex-dates. Ex-dates = corporate-actions cash dividends plus steps seen in the Alpaca ratio but missing
  from corporate actions (TT 2016–2019; several Nov/Dec 2026 ex-dates not yet listed). Known gaps: Alpaca's own
  adjustment=all has no SPY dividend before 2016-06-17 (the 2016-03-18 dividend is missing, factor error ≈ 0.5% for
  2016-01..03 SPY sessions). `cash_dividend` for TT/TEL (`foreign` issuers) is sometimes net of withholding
  (e.g. TT 2023-06 0.5625 = 0.75 × 0.75); the factor does not use it.

## Per symbol — SIP 5-min (`m5/`)

`present %` = bars with a trade / grid bars. `full days %` = sessions with all grid bars present.
Missing sessions = calendar sessions with zero bars.

| sym | first | last | sessions (calendar) | with bars | missing sessions | present % | full days % | half-days | splits applied | daily range (rows) | m5 MB |
|---|---|---|---|---|---|---|---|---|---|---|---|
| META | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 14.7 |
| MSFT | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 14.0 |
| AAPL | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | 2020-08-31 x4 | 2016-01-04 .. 2026-12-07 (2748) | 14.3 |
| NVDA | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | 2021-07-20 x4, 2024-06-10 x10 | 2016-01-04 .. 2026-12-07 (2748) | 16.1 |
| AVGO | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | 2024-07-15 x10 | 2016-01-04 .. 2026-12-07 (2748) | 14.4 |
| AMD | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 14.2 |
| ARM | 2023-09-14 | 2026-12-07 | 811 | 811 | 0 | 99.95 | 99.9 | 8 | none | 2023-09-14 .. 2026-12-07 (811) | 4.4 |
| QCOM | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 12.6 |
| MRVL | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.7 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 12.3 |
| MPWR | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 98.16 | 51.5 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 12.7 |
| AMAT | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 12.9 |
| LRCX | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.98 | 99.2 | 22 | 2024-10-03 x10 | 2016-01-04 .. 2026-12-07 (2748) | 14.2 |
| TER | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 100.00 | 99.8 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 11.7 |
| CDNS | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.5 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 11.8 |
| ANET | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.86 | 95.3 | 22 | 2021-11-18 x4, 2024-12-04 x4 | 2016-01-04 .. 2026-12-07 (2748) | 13.1 |
| CSCO | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 12.2 |
| TEL | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.95 | 99.2 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 11.2 |
| PWR | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.92 | 98.1 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 12.0 |
| EME | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 97.28 | 41.3 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 11.4 |
| TT | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.93 | 98.2 | 22 | 2020-03-02 x1.289 | 2016-01-04 .. 2026-12-07 (2748) | 12.2 |
| CMI | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.87 | 95.7 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 12.3 |
| QQQ | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.99 | 99.8 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 14.0 |
| IEF | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 99.98 | 98.9 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 11.7 |
| SPY | 2016-01-04 | 2026-12-07 | 2748 | 2748 | 0 | 100.00 | 99.8 | 22 | none | 2016-01-04 .. 2026-12-07 (2748) | 13.7 |

Total SIP m5 size: 304 MB.

## Per symbol — IEX 5-min (`m5_iex/`)

| sym | first | last | sessions (calendar) | with bars | missing sessions | present % | full days % | half-days | splits applied | m5_iex MB |
|---|---|---|---|---|---|---|---|---|---|---|
| META | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.67 | 92.1 | 13 | none | 7.6 |
| MSFT | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.83 | 96.5 | 13 | none | 7.2 |
| AAPL | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.88 | 99.8 | 13 | 2020-08-31 x4 | 7.0 |
| NVDA | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.72 | 93.6 | 13 | 2021-07-20 x4, 2024-06-10 x10 | 7.9 |
| AVGO | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 93.67 | 44.7 | 13 | 2024-07-15 x10 | 7.5 |
| AMD | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.86 | 98.8 | 13 | none | 7.0 |
| ARM | 2023-09-14 | 2026-12-07 | 811 | 810 | 1 (2025-03-10) | 97.04 | 46.6 | 8 | none | 3.5 |
| QCOM | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.41 | 81.5 | 13 | none | 6.3 |
| MRVL | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.58 | 87.5 | 13 | none | 6.5 |
| MPWR | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 64.82 | 7.1 | 13 | none | 5.5 |
| AMAT | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.10 | 76.1 | 13 | none | 6.9 |
| LRCX | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 88.29 | 36.2 | 13 | 2024-10-03 x10 | 7.0 |
| TER | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 90.24 | 17.1 | 13 | none | 5.7 |
| CDNS | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 90.37 | 20.6 | 13 | none | 6.0 |
| ANET | 2020-07-27 | 2026-12-07 | 1600 | 1598 | 2 (2021-10-25, 2025-03-10) | 90.88 | 36.3 | 13 | 2021-11-18 x4, 2024-12-04 x4 | 6.4 |
| CSCO | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.86 | 98.8 | 13 | none | 6.2 |
| TEL | 2020-07-27 | 2026-12-07 | 1600 | 1598 | 2 (2021-10-25, 2025-03-10) | 89.19 | 8.4 | 13 | none | 5.3 |
| PWR | 2020-07-27 | 2026-12-07 | 1600 | 1598 | 2 (2021-10-25, 2025-03-10) | 82.88 | 7.4 | 13 | none | 5.9 |
| EME | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 49.97 | 0.0 | 13 | none | 4.1 |
| TT | 2020-07-27 | 2026-12-07 | 1600 | 1598 | 2 (2021-10-25, 2025-03-10) | 88.97 | 16.6 | 13 | 2020-03-02 x1.289 | 5.9 |
| CMI | 2020-07-27 | 2026-12-07 | 1600 | 1598 | 2 (2021-10-25, 2025-03-10) | 78.31 | 3.9 | 13 | none | 5.4 |
| QQQ | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.74 | 93.2 | 13 | none | 7.2 |
| IEF | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 83.73 | 4.7 | 13 | none | 4.6 |
| SPY | 2020-07-27 | 2026-12-07 | 1600 | 1599 | 1 (2025-03-10) | 99.87 | 99.4 | 13 | none | 7.3 |

Total IEX m5 size: 150 MB.

## Dividend factors (`div_factors.parquet`)

`max_dev_vs_alpaca` = largest |alpaca_factor / factor − 1| (Alpaca rounding noise). `amount_match_*` = ex-dates where
implied_dividend is within 1% / 5% of the corporate-actions amount (misses are rounding on low split-adjusted prices,
e.g. NVDA before 2024).

| symbol   |   ex_dates |   from_corporate_actions |   detected_only | first_ex   | last_ex    |   min_factor | max_dev_vs_alpaca   | amount_match_1pct   | amount_match_5pct   |
|:---------|-----------:|-------------------------:|----------------:|:-----------|:-----------|-------------:|:--------------------|:--------------------|:--------------------|
| META     |         11 |                       11 |               0 | 2024-02-21 | 2026-09-21 |       0.9905 | 0.005%              | 11/11               | 11/11               |
| MSFT     |         44 |                       43 |               1 | 2016-02-16 | 2026-11-19 |       0.8684 | 0.015%              | 43/43               | 43/43               |
| AAPL     |         44 |                       44 |               0 | 2016-02-04 | 2026-11-12 |       0.8987 | 0.034%              | 39/44               | 44/44               |
| NVDA     |         44 |                       43 |               1 | 2016-02-29 | 2026-12-02 |       0.9719 | 0.076%              | 8/43                | 25/43               |
| AVGO     |         43 |                       43 |               0 | 2016-03-16 | 2026-09-21 |       0.7709 | 0.077%              | 38/43               | 43/43               |
| AMD      |          0 |                        0 |               0 | NaT        | NaT        |       1      | 0.000%              | 0/0                 | 0/0                 |
| ARM      |          0 |                        0 |               0 | NaT        | NaT        |       1      | 0.000%              | 0/0                 | 0/0                 |
| QCOM     |         45 |                       44 |               1 | 2016-02-29 | 2026-12-03 |       0.7324 | 0.016%              | 44/44               | 44/44               |
| MRVL     |         43 |                       43 |               0 | 2016-03-24 | 2026-10-09 |       0.9173 | 0.044%              | 21/43               | 41/43               |
| MPWR     |         43 |                       43 |               0 | 2016-03-29 | 2026-09-30 |       0.9142 | 0.011%              | 43/43               | 43/43               |
| AMAT     |         44 |                       43 |               1 | 2016-02-23 | 2026-11-19 |       0.8857 | 0.032%              | 35/43               | 43/43               |
| LRCX     |         44 |                       43 |               1 | 2016-03-07 | 2026-12-02 |       0.8644 | 0.077%              | 36/43               | 43/43               |
| TER      |         44 |                       43 |               1 | 2016-02-24 | 2026-11-23 |       0.9388 | 0.029%              | 27/43               | 43/43               |
| CDNS     |          0 |                        0 |               0 | NaT        | NaT        |       1      | 0.000%              | 0/0                 | 0/0                 |
| ANET     |          0 |                        0 |               0 | NaT        | NaT        |       1      | 0.000%              | 0/0                 | 0/0                 |
| CSCO     |         43 |                       43 |               0 | 2016-04-04 | 2026-10-02 |       0.7269 | 0.030%              | 43/43               | 43/43               |
| TEL      |         44 |                       43 |               1 | 2016-02-24 | 2026-11-20 |       0.8267 | 0.012%              | 43/43               | 43/43               |
| PWR      |         32 |                       32 |               0 | 2018-12-31 | 2026-10-01 |       0.9804 | 0.026%              | 15/32               | 32/32               |
| EME      |         44 |                       44 |               0 | 2016-01-14 | 2026-10-15 |       0.9567 | 0.012%              | 32/44               | 44/44               |
| TT       |         44 |                       27 |              17 | 2016-03-09 | 2026-12-04 |       0.8498 | 0.018%              | 27/27               | 27/27               |
| CMI      |         44 |                       44 |               0 | 2016-02-17 | 2026-11-20 |       0.7515 | 0.009%              | 44/44               | 44/44               |
| QQQ      |         44 |                       44 |               0 | 2016-03-18 | 2026-09-21 |       0.9239 | 0.006%              | 42/44               | 43/44               |
| IEF      |        130 |                      130 |               0 | 2016-02-01 | 2026-12-01 |       0.775  | 0.008%              | 89/130              | 130/130             |
| SPY      |         41 |                       41 |               0 | 2016-06-17 | 2026-09-18 |       0.8491 | 0.003%              | 40/41               | 41/41               |

## Half-days 2016–2026 (calendar rule, 13:00 close)

2016-11-25, 2017-07-03, 2017-11-24, 2018-07-03, 2018-11-23, 2018-12-24, 2019-07-03, 2019-11-29, 2019-12-24, 2020-11-27, 2020-12-24, 2021-11-26, 2022-11-25, 2023-07-03, 2023-11-24, 2024-07-03, 2024-11-29, 2024-12-24, 2025-07-03, 2025-11-28, 2025-12-24, 2026-11-27, 2026-12-24

## Split events

| symbol   | ex_date    |   ratio | adjust_volume   | kind                  | in_corporate_actions   | in_daily_bars   | agree   |
|:---------|:-----------|--------:|:----------------|:----------------------|:-----------------------|:----------------|:--------|
| AAPL     | 2020-08-31 |   4     | True            | split                 | True                   | True            | True    |
| NVDA     | 2021-07-20 |   4     | True            | split                 | True                   | True            | True    |
| NVDA     | 2024-06-10 |  10     | True            | split                 | True                   | True            | True    |
| AVGO     | 2024-07-15 |  10     | True            | split                 | True                   | True            | True    |
| LRCX     | 2024-10-03 |  10     | True            | split                 | True                   | True            | True    |
| ANET     | 2021-11-18 |   4     | True            | split                 | True                   | True            | True    |
| ANET     | 2024-12-04 |   4     | True            | split                 | True                   | True            | True    |
| TT       | 2020-03-02 |   1.289 | False           | spin-off (price only) | True                   | False           | False   |
