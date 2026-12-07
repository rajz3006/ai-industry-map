# Sweep strategy scanner: developer spec

Dec 7, 2026 · @Raj N

## Goal and scope

Build one Python service that scans a list of symbols once a day after the US close, tracks each symbol through the four-step sweep setup, backtests the same rules on history, and records paper trades. It covers longs and shorts on daily bars only.

Build these five parts:

1. **Data layer:** daily bars from a swappable provider, cached locally.
2. **Rule engine:** pool detection plus a per-symbol, per-side state machine. It is one pure function that the scanner and the backtester both call, so live and backtest results can never drift apart.
3. **Daily scanner:** a watchlist of every symbol by step, plus alerts when a step fires.
4. **Backtester:** per-symbol and pooled results, with baselines.
5. **Paper ledger:** simulated orders, fills and exits, behind an adapter so a paper broker can be plugged in later.

The reference implementation is `msft-sweep/sweep.py` in this project's files. Your engine must reproduce its six MSFT trades exactly (see Acceptance tests). Nothing in this build places a real order.

## The strategy in four steps

Price runs into a pool of resting stops, then the big buyer or seller shows its hand. The bot enters only after all four steps confirm, in order, and resets the moment one fails.

1. **Sweep:** price trades through a pool, but not so far that it becomes a breakdown.
2. **Displacement:** a strong bar back through the swept level, with range, close and volume all confirming.
3. **Reclaim and hold:** the next closes stay on the reclaimed side of the level.
4. **Momentum:** a close beyond the displacement's extreme while MACD momentum is speeding up.

The long side sweeps pools below price; the short side is the exact mirror on pools above. Never enter on the sweep, never enter early, and never carry a half-finished setup forward after a step misses its window.

## Data inputs and providers

Use daily OHLCV bars, split-adjusted for both prices and volume. Pool levels must match the chart a trader sees, so do not dividend-adjust the bars the rules run on. Keep a separate total-return series only for the buy-and-hold baseline.

- **Provider interface:** `get_daily_bars(symbol, start, end) -> DataFrame[date, open, high, low, close, volume]`, plus `get_corporate_actions(symbol)` and `get_sector(symbol)`. Every provider returns the same schema, sorted by date, one row per session, dates in US Eastern.
- **First providers:** Yahoo Finance (no key, unofficial, rate-limited) and Finnhub (key required; confirm the chosen plan includes daily candles). Add others behind the same interface.
- **Secrets:** read keys from environment variables only, such as `FINNHUB_API_KEY`. No key ever goes in code, config files, logs or alerts.
- **Cache:** store bars per symbol in Parquet or SQLite. On each run, fetch only the last 10 sessions and overwrite them, so late corrections land.
- **When to run:** after the close, once the provider's daily bar is final (default 4:30 PM ET / 1:30 PM PT). A bar is final only if its date is a completed session on the exchange calendar (use `pandas_market_calendars` or equal). Never run the rules on a live, partial bar.
- **History:** load at least 260 sessions before the first date you scan, so ATR, the 20-day volume average, MACD and the 120-session pool lookback are warm.
- **Data checks, per symbol per run:** no missing sessions, high >= max(open, close), low <= min(open, close), volume > 0, and no one-day move over 40% unless a split explains it. A symbol that fails is marked `DATA_ERROR` on the watchlist and skipped, never scanned on bad data.
- **Splits:** when a split lands, re-download the symbol's full history and rebuild its state from scratch.

## Pool detection

A pool is a recent high or low that price has not yet traded through. Compute pools for bar `t` using only bars before `t`.

**Pools below price (long side):**

1. **Swing lows:** bar `i` is a swing low when `low[i]` is lower than the lows of the `swing_k` bars on each side (default 3). Only bars in the last `pool_lookback` sessions count (default 120), and bar `i` must be at least `swing_k` bars before `t`.
2. **Unswept only:** keep a swing low only if no bar between `i+1` and `t-1` traded below it.
3. **Prior-week low:** the lowest low of the previous calendar week (weeks end Sunday). Keep it only if no bar earlier in the current week has traded below it.

**Pools above price (short side):** the mirror image, using swing highs and the prior-week high.

Each pool carries its price, its type (`swing` or `prior_week`) and the date that formed it, so alerts can say which stops were hit. Levels that differ by less than a cent are the same pool. Equal-lows clustering, monthly levels and round numbers are not in v1; add them later only as config options that default to off.

Pools also set the target. For a long, the target candidates are the unswept pools above the entry; for a short, the pools below.

## Per-symbol state machine

Each symbol runs two independent machines, one long and one short. Derive the state by replaying the engine over the symbol's full history every run; do not hand-edit or persist state as the source of truth. This guarantees the scanner and the backtester always agree. Formulas below are for the long side; the short side flips every comparison and swaps lows for highs.

**Indicators (bar `t`):**

- `atr_prev[t]`: Wilder ATR(14) of true range, taken from bar `t-1`, so it is known before bar `t` opens.
- `avg_vol[t]`: mean volume of the 20 sessions before `t`.
- `hist[t]`: MACD(12, 26, 9) histogram on closes, EMAs with `adjust=False`.

**Step 1, sweep (bar `s`):** among the pools known before `s`, the swept ones are those with `low[s] < L` and `L - low[s] <= sweep_depth_atr × atr_prev[s]` (default 1.5). If any are swept, take `L` = the lowest swept pool and set the sweep extreme `X = low[s]`.

**Step 2, displacement (bar `k` from `s` to `s + disp_window`, default 3):** first set `X = min(X, low[k])`. If `L - X > sweep_depth_atr × atr_prev[s]`, the setup fails as a breakdown. Otherwise bar `k` is the displacement bar `D` when all five checks pass:

1. `high[k] - low[k] >= disp_range_atr × atr_prev[k]` (default 1.5)
2. `(close[k] - low[k]) / (high[k] - low[k]) >= 1 - close_zone` (default zone 0.25, so the top quarter)
3. `volume[k] >= disp_rvol × avg_vol[k]` (default 1.5)
4. `close[k] > L`
5. `close[k] > open[k]`

The sweep bar itself may be the displacement bar. No passing bar inside the window means the setup fails.

**Step 3, reclaim and hold:** `close[D+1] > L` and `close[D+2] > L` (`hold_bars`, default 2). Any close at or below `L` fails the setup.

**Step 4, momentum (bar `m` from `D+2` to `D + mom_window`, default 5):** if `close[m] <= L`, fail. If `close[m] > max(high[D .. m-1])` and `hist[m] > hist[m-1]`, bar `m` is the signal bar. No signal by `D + mom_window` means the setup expires.

When a setup fails or expires, resume scanning at bar `s+1`, so a later sweep can start a new setup. While a trade is open on a side, ignore new setups on that side until the bar after it exits.

**States to report:**

| State | Meaning | Leaves when |
| --- | --- | --- |
| `IDLE` | No sweep in progress | Step 1 fires |
| `SWEPT` | Waiting for displacement, day n of 3 | Step 2 passes, breakdown, or window ends |
| `HOLDING` | Displacement done, close n of 2 | Both closes hold, or one fails |
| `MOMENTUM_WATCH` | Holds done, waiting until D+5 | Signal, close below `L`, or window ends |
| `SIGNAL` | All four steps passed today | Entry at next open |
| `IN_TRADE` | Position open | Stop, target or time stop |
| `DATA_ERROR` | Bars failed checks | Clean data next run |

For `IDLE`, also report the nearest unswept pool on that side, its distance in ATR, and the sweep floor `L - sweep_depth_atr × atr_prev`.

## Signals, orders and exits

A signal on bar `m` becomes a market-on-open buy (or short) at the next session's open. Every price below is long-side; shorts mirror it.

- **Entry:** `E = open[m+1]`. Size the position at that fill, not at the signal close.
- **Stop:** `S = X - stop_buffer_atr × atr_prev[m]` (default 0.1, which was 1.6 points on MSFT). Place it as a good-till-cancelled stop the moment the entry fills.
- **Risk:** `R = E - S`. If `R <= 0` because the open gapped through the stop, skip the trade and log it.
- **Partial:** sell half at `E + partial_r × R` (default 1.0), then move the stop on the rest to `E`.
- **Target:** the nearest unswept pool above `E` that is at least `min_target_r × R` away (default 1.0). If there is none, use `E + fallback_target_r × R` (default 2.0). Fix the target at entry; do not move it.
- **Time stop:** sell what is left at the close of session `entry + time_stop_bars` (default 15; the entry day is day 0).

**Fill rules, checked in this order on each bar from the entry day on:**

1. The open is at or through the stop: exit at the open.
2. The low touches the stop: exit at the stop.
3. The high reaches `E + R` and the partial is not done: sell half at `E + R` and move the stop to `E`.
4. The high reaches the target: exit the rest at the target.

When one bar touches both the stop and a profit level, assume the stop filled first. A signal on the last bar of data is reported as `SIGNAL`, with no fill until the next open exists.

The paper ledger records each order with its type, price, time, reason (`entry`, `stop`, `breakeven`, `partial`, `target`, `time`) and the setup id it came from.

## Position sizing and portfolio caps

Every trade risks `risk_pct` of current paper equity (default 0.5%). Shares are `floor(risk_pct × equity / R)`, using the actual entry fill.

Apply these caps before accepting a signal. Defaults are placeholders until Raj sets them (see Open questions).

- **Position size cap:** no single position over `max_position_pct` of equity (default 20%). A very tight stop would otherwise make a huge position.
- **Open trades:** at most `max_open_trades` at once (default 5).
- **Total open risk:** the sum of open risk stays at or under `max_open_risk_pct` (default 2.5%). After the partial and the move to breakeven, a trade's open risk counts as 0.
- **Sector:** at most `max_per_sector` open trades in one sector in the same direction (default 2).
- **Correlation:** skip a signal if its 60-day daily-return correlation with any open same-direction position is above `max_corr` (default 0.8).
- **One position per symbol:** if a symbol already has an open trade, ignore a signal on the opposite side.
- **Shorts:** skip short signals on symbols under $5 or flagged not shortable by the paper broker.

When more signals arrive on one day than there are free slots, rank them by smallest risk in ATR (`R / atr_prev`), then by highest displacement relative volume, then alphabetically. Every skipped signal is logged and shown on the watchlist with the cap that blocked it.

## Backtest requirements

The backtester replays the same engine bar by bar, so a backtest trade and a live alert come from the same code. MSFT alone gave 6 trades in 10 years, so judge the strategy on the pooled universe, not on any one symbol.

- **No look-ahead:** a decision on bar `t` may read only bars up to `t`. Thresholds use `atr_prev` and `avg_vol` from before the bar. Pools use only earlier bars. Add a test that truncates the data at random dates and checks that every signal before the cut is unchanged.
- **Fills:** entries at the next open, exits per the fill rules above, stop before profit on the same bar.
- **Costs:** slippage of `slippage_bps` per side (default 5) and `stop_slippage_bps` extra on stop and gap exits (default 10). Commission `commission_per_share` (default 0). Rerun with costs doubled and report both.
- **Survivorship:** the universe for each past date must be the symbols that were listed then. If the provider can't supply delisted symbols, say so on every report.
- **Out of sample:** the defaults were chosen on MSFT only. Freeze them, then report 2014–2020 and 2021–present separately, and every symbol except MSFT as its own block. If a parameter is ever tuned, use walk-forward: tune on 3 years, test on the next 1, roll forward a year at a time, and report only the test years.
- **Per-symbol overrides:** allowed in config, but only when walk-forward evidence supports them. Report how many symbols use overrides.
- **Portfolio simulation:** run with the caps from the sizing section on a $100,000 starting paper account, compounding.

**Report these, long and short separately, per symbol and pooled:** trade count, win rate, average and median R, total R, profit factor, max drawdown in R and in percent, average days held, exit reasons (stop, breakeven, target, time), and a bootstrap 90% confidence interval on average R. Also report results by year and by trend (signal close above or below the 200-day average). Do not call any result an edge with fewer than 100 pooled trades.

**Funnel:** count, per side, how many sweeps reached each step: sweeps, displacements, holds, momentum signals, entries. MSFT had 228 low-sweep days and 14 displacements.

**Baselines, same symbols and dates:**

1. Buy and hold, total return.
2. Displacement only: enter at the next open after step 2, same stop and exits. This shows what steps 3 and 4 add or cost.
3. Random entry: same number of trades, same holding rules, random dates, 1,000 runs.

## Outputs: symbol pages, dashboard and alerts

Every run produces one page per symbol that shows the long and the short setup together, laid out like the existing MSFT sweep setup page (`msft-sweep/index.html` in this project's files). A dashboard lists every symbol by step and links to its page.

### Symbol page

Top to bottom, each page has:

1. **Headline:** one sentence with the furthest step on each side and the level to watch, for example “MSFT is at step 0: no sweep yet, and the pool to watch is 446.13”.
2. **Figure tiles:** last close and date, pool below, sweep floor, pool above, sweep ceiling, ATR(14). The tile for the level that matters most right now is highlighted.
3. **Chart:** about six months of sessions (config chart\_sessions, default 121, the MSFT page's window), specified below.
4. **Long and short checklists:** steps 1 to 4 for each side, each with a status (`waiting`, `now`, `done`, `failed`, `far away`) and the exact numbers for that symbol today: the pool and floor, the minimum range in points, the minimum volume in shares, the hold level, and the current MACD histogram with its direction.
5. **Trade plan table:** long and short columns for entry, stop, 1R, partial, targets (the actual pool prices), time stop and share count for the configured account. If a trade is open, show its live entry, stop, targets and days left instead.
6. **Backtest table:** the symbol's base results long and short, plus the funnel counts.
7. **Data note:** provider, last bar date, and the indicator settings.

### Chart specification

One SVG, two panes sharing the date axis.

- **Price pane:** daily candles (green up, red down) for the chart window, with the 200-day average as a thin line.
- **Volume pane:** bars under the price pane, coloured like the candle, with a dashed line at `disp_rvol × avg_vol` so a qualifying displacement volume is visible.
- **Pools:** every unswept pool within 3 ATR of the last close, drawn as a horizontal line from the bar that formed it to the right edge, labelled with price and type. The nearest pool on each side is solid and labelled “pool below” or “pool above”; others are thin.
- **Sweep zones:** a shaded band from the nearest pool below down to its sweep floor (long, pink) and from the nearest pool above up to its ceiling (short, gold).
- **Step markers:** letters on the bars of any setup in progress and of past setups in the window. `S` sweep, `D` displacement, `H` each hold close, `M` momentum signal, `E` entry, `T` target, `X` stop, `B` breakeven, `Z` time exit. Long letters sit under the bar, short letters above it. A failed setup's letters are grey with the step it failed at.
- **Trade levels:** for an open trade, horizontal lines from the entry bar for entry, stop and target, plus the 1R line until the partial fills.
- **Last price:** a tag on the right edge with the last close.
- **Manual levels:** optional per-symbol levels from config (Raj's own lines), dashed and grey, labelled with his note.
- **Legend:** one row under the chart naming each colour and letter.

The page reads the browser's light or dark setting and must work at 380 px wide, as the MSFT page does.

### How pages are generated

- The engine writes a JSON payload per symbol: bars, indicators, pools, zones, markers, checklist statuses, plan and backtest rows. All numbers come from the engine; the template computes nothing.
- Render each page with a Jinja2 template built from `msft-sweep/index.html`: keep its layout, colours and SVG drawing script, and replace the hard-coded MSFT values with the payload.
- Output is static, self-contained HTML in `output/YYYY-MM-DD/`, one file per symbol plus `index.html`. No server is needed to open them.
- Also save a PNG of each chart (headless browser screenshot at 1200 × 700) for alerts.

### Dashboard

`index.html` holds one table, one row per symbol: symbol, last close, long step and status, short step and status, nearest pool each side with distance in ATR, open trade P&L in R, and the date of the next deadline (displacement window end, hold day, momentum window end). Sort by the furthest step on either side, so symbols closest to a signal come first. Each row links to its symbol page. Symbols in `DATA_ERROR` are listed last with the reason.

### Alerts

Send an alert when a step fires, a setup fails after step 2, a signal fires, or a trade exits. Example text:

```
MSFT long: step 2 displacement passed on Dec 9 (range 27.1, close in top 18%, volume 2.1x).
Needs 2 closes above 446.13 on Dec 10 and Dec 11. Fails on any close at or below 446.13.
```

```
MSFT long: SIGNAL on Dec 14 close. Buy at Dec 15 open. Stop 442.80. Half at +1R, target 495.90, time stop Jan 6.
Paper size: 20 shares at 0.5% risk on $100,000 if it opens near 467.
```

Each alert carries the symbol page link and the chart PNG. A daily summary goes out after every run, even when nothing fired.

## Config, logging and tests

### Config

One YAML file holds the universe, provider, schedule, alert channels, portfolio caps, defaults and per-symbol overrides. Validate it at startup and refuse to run on unknown keys. Every rule threshold is a parameter; no MSFT number appears in code.

| Parameter | Default | MSFT on Dec 4 | Meaning |
| --- | --- | --- | --- |
| `atr_len` | 14 | ATR 15.66 | Wilder ATR length |
| `vol_avg_len` | 20 | 27.4M | Volume average length |
| `macd` | 12, 26, 9 | hist −4.92 | MACD settings |
| `swing_k` | 3 |  | Bars each side of a swing point |
| `pool_lookback` | 120 |  | Sessions searched for swing pools |
| `use_prior_week` | true | 446.13 / 495.90 | Prior-week low and high as pools |
| `sweep_depth_atr` | 1.5 | floor 422.64 | Max sweep depth past the pool |
| `disp_window` | 3 |  | Sessions after the sweep to find displacement |
| `disp_range_atr` | 1.5 | 23.5 points | Min displacement range |
| `close_zone` | 0.25 | top 25% | Close location band |
| `disp_rvol` | 1.5 | 41.1M shares | Min displacement volume vs average |
| `hold_bars` | 2 |  | Closes that must hold the level |
| `mom_window` | 5 |  | Last session after displacement for momentum |
| `stop_buffer_atr` | 0.1 | 1.6 points | Stop distance past the sweep extreme |
| `partial_r` | 1.0 |  | Where half is sold |
| `min_target_r` | 1.0 |  | Nearest pool target must be at least this far |
| `fallback_target_r` | 2.0 |  | Target when no pool qualifies |
| `time_stop_bars` | 15 |  | Sessions after entry before the rest is sold |
| `risk_pct` | 0.5% |  | Paper equity risked per trade |

Per-symbol overrides sit under `symbols.<TICKER>.params`, and manual chart levels under `symbols.<TICKER>.levels`, for example MSFT's 471.96 and 487.20.

### Logging

Write one structured JSON line per event: run start and end, data fetch, data check failures, every state change with the numbers that decided it (for example `range=27.1 needed=23.5`), every signal, every skipped signal and the cap that blocked it, and every paper fill. Keep logs for a year. A run that fails part-way must still send the daily summary, listing the symbols it could not process.

### Unit tests

- Each of the five displacement checks at its exact boundary: a range of exactly `1.5 × atr_prev` passes, and a close exactly at `L` fails.
- Pool detection on a hand-made series: swing lows found, swept pools removed, prior-week low dropped once taken.
- Mirror test: flip a price series (`p → C − p`, highs and lows swapped, volume unchanged). Every long signal on the original must appear as a short signal on the same date in the flipped series.
- No look-ahead: cut the data at 50 random dates; every signal before each cut must be unchanged.
- Fill rules: gap through the stop, stop and target on the same bar, partial then target on the same bar, time stop.
- Caps: a sixth signal is skipped at 5 open trades; a third same-sector trade is skipped.

### Acceptance tests on MSFT

Use `msft-sweep/msft_daily_2016-12-05_to_2026-12-04.csv`, scanning from bar 260, with all defaults.

**1. Parity with the reference script.** The engine must produce exactly these six trades:

| Side | Sweep | Signal | Entry | Entry price | Stop | Target | Exit | Reason | R |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Long | 2018-02-09 | 2018-02-13 | 2018-02-14 | 88.51 | 83.57 | 96.07 | 2018-03-08 | time | +1.10 |
| Short | 2020-09-02 | 2020-09-08 | 2020-09-09 | 207.60 | 233.49 | 176.60 | 2020-09-30 | time | −0.11 |
| Long | 2022-01-24 | 2022-01-31 | 2022-02-01 | 310.41 | 274.99 | 349.67 | 2022-02-23 | time | −0.85 |
| Long | 2022-07-26 | 2022-07-29 | 2022-08-01 | 277.82 | 248.75 | 315.95 | 2022-08-22 | time | 0.00 |
| Long | 2026-06-25 | 2026-07-01 | 2026-07-02 | 384.48 | 347.88 | 466.32 | 2026-07-24 | time | −0.08 |
| Short | 2026-11-04 | 2026-11-11 | 2026-11-12 | 521.10 | 560.73 | 477.15 | 2026-12-01 | target | +1.05 |

**2. June 2026 long, step by step.** Jun 25 sweeps the Mar 30 swing low 356.28 with a low of 349.20. Jun 26 is the displacement: range 1.71 ATR, close at 83% of the range, volume 4.32× average. Jun 29 and Jun 30 hold above 356.28. Jul 1 is the momentum signal (close 384.28 above the 380.50 high since displacement, histogram rising). Entry Jul 2 at 384.48.

**3. November 2026 failed displacement.** Nov 25 sweeps the prior-week low 481.03 down to 477.39, but its range is only 0.96 ATR and volume 0.87× average. No bar through the end of its window passes step 2, so the long machine returns to `IDLE` and no long trade appears in November.

**4. November 2026 short.** Nov 4 sweeps the Oct 13 swing high 551.15. Nov 5 displaces down, Nov 11 signals, entry Nov 12 at 521.10, target 477.15 hit Dec 1 for +1.05R.

**5. State after the Dec 4 close.** Both sides are `IDLE`. For the next session the long pool is 446.13 (prior-week low) with a floor of 422.64, and the short pool is 495.90 (prior-week high) with a ceiling of 519.39. The checklist shows a minimum range of 23.5 and a minimum volume of 41.1M.

**6. MSFT page matches the existing one.** Generate the MSFT page from the Dec 4 data and compare it with `msft-sweep/index.html`. These must match: the same 121 sessions (Jun 15 to Dec 4, 2026), the tile values (450.00, 446.13, 422.64, 495.90, 15.66), both sweep zones, the pool lines and labels, the 200-day line, the manual 471.96 and 487.20 lines, the letters S Nov 4, D Nov 5, E Nov 12 and T Dec 1, both checklists' statuses and numbers, and the base backtest rows. Compare screenshots of both pages at 1200 px wide in light and dark mode. The only allowed differences are the new letters (H, M, and the June long setup) and the legend entries for them.

## Out of scope and open questions

**Out of scope for v1:**

- Placing any order with a real brokerage account. Paper only, unless Raj decides otherwise later.
- Intraday data, intraday entries or a near-close preview run.
- Options, futures and crypto.
- Automatic parameter tuning in production. Tuning happens offline, by walk-forward, and a person approves the change.
- A hosted web app or login. Pages are static files.

**Open questions only Raj can answer.** The build can start on the defaults, but these must be settled before the first real run:

1. **Universe:** which symbols? For example his own watchlist, the S&P 100, or liquid US stocks over $10 with over $50M average daily dollar volume.
2. **Data provider:** free Yahoo, or a keyed plan such as Finnhub? Survivorship-free history usually needs a paid source.
3. **Paper broker:** keep the internal ledger only, or connect a broker's paper account (for example Alpaca or Interactive Brokers)?
4. **Alerts:** where should they go: email, Telegram, Slack, or somewhere else?
5. **Account and caps:** starting paper equity, and whether 5 open trades, 2.5% total risk and 2 per sector suit him.
6. **Earnings:** skip setups whose hold or trade window crosses an earnings date? MSFT's Jul 30, 2026 earnings gap shows the risk.
7. **Shorts:** paper-trade them, or log them only until the pooled backtest shows an edge?
8. **Where it runs:** his own computer on a schedule, a small cloud server, or a scheduled CI job.
