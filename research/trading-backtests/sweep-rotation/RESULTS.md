# R1: Sweep Setups 2026 rotation test (long only, no stops, 5 slots)

Research only. Nothing here is deployed. Run date: 2026-12-07.

- Scripts: `fetch.ts` downloads and saves the data, `backtest.ts` does the rest, and `run.sh <script>` loads the Alpaca keys and runs a script.
- Outputs: `results.json` (all numbers), `signals-2026.csv` (every signal event), and per-run `equity-<run>.csv`, `positions-<run>.csv` and `rotations-<run>.csv`.

## Setup

- **Period:** signal bars from 2026-01-02 to 2026-12-04 (233 sessions). Entries run from Jan 5 to Dec 4. Open holdings are marked at the Dec 4 close. Earlier history is used only to warm up indicators and pools.
- **Data:** Alpaca SIP daily bars, split-adjusted and checked by `loadSweepBars`. The universe is the 94 US symbols on today's Markets list. TCEHY has no data, so 93 symbols are tested. Baselines use total-return closes (`adjustment=all`).
- **Account and trading rules:** $100,000 start, long only, at most 5 holdings. Each buy is 20% of the account value at the previous close, capped by cash. There is no stop, no target and no time stop. Slippage is 5 bps per side. Cash earns nothing. Fractional shares are allowed.
- **Ranking:** signals with the same entry day are ranked by smallest risk in ATR, then higher displacement RVOL, then alphabetically. Risk in ATR is (signal close − (sweep low − 0.1·ATR)) / ATR, with ATR = `atrPrev` at the signal bar.
- **Rotation:** when all 5 slots are full, the weakest holding is the one with the lowest return since its entry fill, measured at the previous close. Holdings bought the same day are excluded.
  - Rule 1 sells the weakest at the open only if it is below its entry price.
  - Rule 2 always sells it.

### How the signal list was built (the engine suppresses events)

`runSweepEngine` scans each side one setup at a time. While a setup is in progress or a trade is open, it does not look at new sweeps, and it drops signals that land on a bar it has already examined ("stale"). No parameter turns this off, so `engine.setups` is not the complete event list.

`backtest.ts` therefore copies the engine's long-side `trySetup` logic. It uses the same `prepareSweep` indicators and pools and the exported `displacementCheck`, and evaluates every bar as a possible sweep independently. Nothing under `src/` was changed. Each evaluation reads only bars up to its signal bar, and entry is at the next open, so there is no look-ahead.

- **Check 1:** all 19,980 long setups the engine produced (with `allowRetroactiveSignals: true`) are reproduced exactly: same outcome, displacement bar, signal bar and sweep low. There are 0 mismatches.
- **Check 2:** all 22 long trades the engine made in 2026 (default params) are in list B. All 63 long trades of the displacement-only engine are in list A.
- **Suppression found:** the engine skipped 1 event in each list, both on APH: A on 2026-01-06 and B on 2026-01-12. They fell while the engine already had an APH long open.
- **Deduplication:** each list has one event per symbol per signal bar. When several sweeps lead to the same bar, the earliest sweep sets the sweep low used for ranking.

**Signals in 2026:**

- **Type A (displacement, step 2 passed):** 64
- **Type B (full 4-of-4 signal):** 23

No signal fell on Dec 4.

## Comparison

| Run | End value (Dec 4) | Return | Max drawdown | Buys | Rotations | Win rate (closed) |
|---|---:|---:|---:|---:|---:|---:|
| **A1** displacement, swap losers only | $113,430 | **+13.43%** | 41.6% | 26 | 21 | 14.3% (21) |
| **A2** displacement, always swap | $94,037 | **−5.96%** | 52.0% | 62 | 57 | 36.8% (57) |
| **B1** full signal, swap losers only | $103,337 | **+3.34%** | 43.2% | 15 | 10 | 10.0% (10) |
| **B2** full signal, always swap | $106,776 | **+6.78%** | 41.1% | 22 | 17 | 35.3% (17) |
| *ref A0: displacement, never rotate* | $72,145 | −27.85% | 41.6% | 5 | 0 | – |
| *ref B0: full signal, never rotate* | $72,248 | −27.75% | 45.5% | 5 | 0 | – |
| QQQ buy and hold (total return) | $107,098 | +7.10% | 19.9% | | | |
| SPY buy and hold (total return) | $107,412 | +7.41% | 11.5% | | | |
| Equal-weight buy and hold, 91 Markets stocks trading on Jan 2 (total return) | $110,088 | +10.09% | 45.5% | | | |
| Original strategy with stops, long only | $99,402 | −0.60% | 1.7% | 22 trades | | 42.9% (21), −0.82 R |
| Original strategy with stops, long + short | $103,078 | +3.08% | 1.5% | 35 of 39 trades | | 55.9% (34), +6.55 R |

**How the baselines were measured:**

- **Buy-and-hold baselines:** they run from the Jan 2 close to the Dec 4 close. The rotation runs also start in cash at the Jan 2 close.
- **Original strategy:** these are the engine's own trades with entry in 2026, run through the app's `simulatePortfolio` with the spec portfolio. That means 0.5% risk per trade, all caps (5 open trades, 2.5% open risk, 20% position cap, sector, correlation), and costs of 5 bps plus 10 bps extra on stop exits.
  - Open trades are marked at Dec 4.
  - R is the summed net R of the closed trades.
  - In the long + short run, 4 trades were skipped by the 5-open-trades cap.
- **Reference runs:** the "never rotate" runs are extra and were not requested. They show what rotation added.

**Peaks before the giveback.** Every curve has its lowest point on 2026-11-20.

| Run | Peak value | Peak date | Gain at peak |
|---|---:|---|---:|
| A1 | $170,821 | Oct 2 | +71% |
| A2 | $174,367 | Jun 4 | +74% |
| B1 | $165,159 | Jun 2 | +65% |
| B2 | $168,847 | Jun 22 | +69% |

## Per run

Returns are net of slippage. Open holdings are marked at the Dec 4 close. Cash is about 0% at the end in every run.

**Two measures of whether rotation helped:**

- **Realized vs. replacement:** the average realized return of each sold holding, compared with the average return of the holding that replaced it over that holding's own life.
- **Like-for-like:** what the sold stock did from the swap-day open to Dec 4, compared with what the replacement did from its fill to Dec 4.

### A1: displacement, swap only losers

- **Result:** $113,430 (+13.43%). Max drawdown 41.6%.
- **Activity:** 26 buys and 21 rotations. 38 signals were skipped: 36 because no holding was below its entry, 2 because the symbol was already held.
- **Rotation, realized:** sold holdings averaged −5.58%. Their replacements averaged +4.27%.
- **Rotation, like-for-like:** sold stocks would have done −13.09% if kept to Dec 4. Their replacements did −2.47%. The replacement did better in 61.9% of swaps.
- **Closed positions:** 21. Win rate 14.3%, which is low by design, because rule 1 only sells losers.
- **End holdings:**

  | Symbol | Bought | Return | P&L |
  |---|---|---:|---:|
  | HPE | Mar 10 | +109.8% | +$19.9k |
  | ASX | Feb 6 | +69.8% | +$11.7k |
  | TEL | Jul 23 | +9.3% | |
  | QCOM | Nov 5 | +7.9% | |
  | GOOGL | Dec 1 | −3.4% | |

- **Best positions:** HPE +109.8% and ASX +69.8%.
- **Worst positions:** COHR −14.9%, BABA −14.0% and VNET −11.5%.

### A2: displacement, always swap

- **Result:** $94,037 (−5.96%). Max drawdown 52.0%.
- **Activity:** 62 buys and 57 rotations. 2 signals were skipped because the symbol was already held.
- **Rotation, realized:** sold holdings averaged −1.33%. Their replacements averaged −0.39%.
- **Rotation, like-for-like:** sold stocks would have done −15.98% if kept to Dec 4. Their replacements did −13.03%. The replacement did better in 52.6% of swaps.
- **Closed positions:** 57. Win rate 36.8%.
- **End holdings:**

  | Symbol | Bought | Return | P&L |
  |---|---|---:|---:|
  | MRVL | Mar 10 | +64.0% | +$11.1k |
  | QCOM | Nov 5 | +7.9% | |
  | ETR | Nov 5 | −2.5% | |
  | MPWR | Nov 10 | −1.9% | |
  | GOOGL | Dec 1 | −3.4% | |

- **Best positions:** MRVL +64.0%, MSFT +37.5% (Jun 29 – Oct 2) and DELL +16.5%.
- **Worst positions:** CIFR −22.0%, GDS −18.0% (GDS total −$5.6k) and CCJ −12.5%.

### B1: full signal, swap only losers

- **Result:** $103,337 (+3.34%). Max drawdown 43.2%.
- **Activity:** 15 buys and 10 rotations. 8 signals were skipped: 7 because no holding was a loser, 1 because the symbol was already held.
- **Rotation, realized:** sold holdings averaged −8.29%. Their replacements averaged +4.79%.
- **Rotation, like-for-like:** sold stocks would have done −28.17% if kept to Dec 4. Their replacements did −10.34%. The replacement did better in 60% of swaps.
- **Closed positions:** 10. Win rate 10%.
- **End holdings:**

  | Symbol | Bought | Return | P&L |
  |---|---|---:|---:|
  | ASX | Feb 10 | +52.2% | +$10.3k |
  | ARM | Feb 11 | +26.5% | +$5.1k |
  | MSFT | Jul 2 | +17.0% | |
  | TEL | Jul 28 | +5.5% | |
  | MPWR | Nov 12 | −6.6% | |

- **Best positions:** ASX +52.2%, ARM +26.5% and MSFT +17.0%.
- **Worst positions:** AAOI −25.8%, DELL −19.7% and GDS −19.2%.

### B2: full signal, always swap

- **Result:** $106,776 (+6.78%). Max drawdown 41.1%.
- **Activity:** 22 buys and 17 rotations. 1 signal was skipped because the symbol was already held.
- **Rotation, realized:** sold holdings averaged −4.05%. Their replacements averaged +0.89%.
- **Rotation, like-for-like:** sold stocks would have done −24.84% if kept to Dec 4. Their replacements did −14.72%. The replacement did better in 58.8% of swaps.
- **Closed positions:** 17. Win rate 35.3%.
- **End holdings:**

  | Symbol | Bought | Return |
  |---|---|---:|
  | ASX | Feb 10 | +52.2% |
  | ARM | Feb 11 | +26.5% |
  | MSFT | Jul 2 | +17.0% |
  | NEE | Oct 7 | +11.8% |
  | CEG | Nov 13 | −12.9% |

- **Best positions:** ASX, ARM and MSFT.
- **Worst positions:** AAOI −25.8%, KKR −22.6% and DELL −19.7%.

## Observations

1. **Two stocks made A1's result.** HPE (+$19.9k) and ASX (+$11.7k) were bought in Feb–Mar and held to the end. Together they made +$31.6k. All other positions together lost $18.2k, for a net of +$13.4k.
   - B1 and B2 depend the same way on ASX and ARM (+$15.4k together).
   - Rule 1 kept these stocks because they were never the losing weakest. From mid-March to late July, A1 froze with the same 5 names and skipped 36 signals.
2. **No stop means you carry the whole market cycle.** All four runs were up +65% to +74% at their peaks (June to October) and gave most of it back in the October–November AI selloff. The lowest point was Nov 20 in every run.
   - The rotation runs' max drawdowns (41–52%) are far above SPY (11%) and QQQ (20%), and about equal to the equal-weight Markets basket (45%).
   - This portfolio is effectively a concentrated, fully invested bet on AI-heavy names.
3. **Rotation helped compared with never rotating.** Both never-rotate runs ended about −28%, because their first five buys in January were stocks that later collapsed (GDS −67%, BIDU −57%, CCJ −34%).
   - In like-for-like terms, the replacement did better than the stock it replaced in 53–62% of swaps. The average gap was +3 to +18 percentage points.
   - Rule 1 works mainly as a loose, delayed stop: it replaces losers.
4. **Rule 1 vs. Rule 2 is mixed and depends on the signal set.**
   - For displacement signals, "always swap" churned (57 rotations) and finished −6% against +13%. It sold the two stocks that carried A1 while they were still small winners:
     - ASX on Mar 10 at +8.6%. It then rose another 56% by Dec 4.
     - HPE on Apr 6 at +12.2%. It then rose another 87%. Its replacement, AAOI, did −64% to Dec 4.
   - For full signals, "always swap" finished ahead (+6.8% against +3.3%), from only 7 extra swaps. That is too few to conclude anything.
5. **Only A1 beat the passive baselines, and with about 4× SPY's drawdown.** B1 and B2 trailed the equal-weight basket.
   - The original strategy with stops was nearly flat (−0.6% long only, +3.1% long + short), with less than 2% drawdown.
   - That is a different risk level: at 0.5% risk per trade, positions are small. It is not a like-for-like return comparison.

## Limits

- **Short sample:** 11 months, one regime (an AI boom and then a sharp selloff), and only 23 full signals and 64 displacements across 93 stocks. One or two winners decide each run, so the differences between runs are mostly about which stocks happened to be picked.
- **Survivorship:** the universe is today's Markets list, which biases results upward. TCEHY has no data.
- **Data adjustment:** the strategy uses split-adjusted prices without dividends, while the baselines include dividends. This slightly favours the baselines.

**Rules I had to interpret:**

- **Period:** "signals from Jan 2" means the signal bar is Jan 2 or later, so the first entries are on Jan 5. Signals from Dec 31, 2025 are excluded.
- **Weakest holding:** measured against the entry fill including slippage.
- **Missing open:** if a sold symbol had no bar on the swap day, the fallback is the previous close.
- **Buy-and-hold start:** the Jan 2 close.
- **Original strategy sizing:** run as the spec portfolio, not as summed R.
- **Correlation cap:** in the original-strategy run it inherits `simulatePortfolio`'s calendar, which starts on Jan 2, so in early January it works from fewer than 60 sessions.

---

# R2: exits for falling markets on A1 and B2

R2 uses the same rules, data, period and costs as R1, with one extra exit added at a time. The script is `r2.ts` (run with `./run.sh r2.ts`). It reads `data/events.json`, which `backtest.ts` now also writes; the R1 numbers are unchanged. The outputs are `r2-results.json`, which includes every sale with its reason, and `equity-R2-<run>.csv`. The base runs in `r2.ts` reproduce R1's A1 and B2 to the dollar.

**What happens each session, in order:**

1. Exits decided at the previous close are filled at the open (5 bps). A filter sale sells everything; otherwise, any trailing stops are sold.
2. If the filter has just switched back on and the run is a (b-rebuy) run, the stocks the filter sold are bought back. Each gets a 20% slot of the previous close's equity, capped by cash.
3. New signals are handled with the R1 rules. While the filter is off, every new signal is skipped.
4. Holdings are marked at the close, and tomorrow's exits are decided from that close.

**The two exits:**

- **Trailing stop:** if a close is more than X% below the highest close since entry (counting the entry-day close), the holding is sold at the next open.
- **QQQ filter:** it is "on" when QQQ's split-adjusted close is at or above its N-day simple moving average.
  - At the Dec 31, 2025 close the 50-day filter was already off, so the 50-day runs make no buys on Jan 5.
  - 50-day switches in the period: 26 (13 off, 13 on). 100-day: 15 (8 off, 7 on).
  - The last switch was off on Oct 29 for both. Every filter run is therefore 100% cash from about Oct 30 to Dec 4.

## Comparison

| Run | End value | Return | Max drawdown | High (date) | Buys / sells | Exits or filter switches | Signals skipped | End holdings |
|---|---:|---:|---:|---|---:|---|---|---|
| **A1 base** (R1) | $113,430 | +13.43% | 41.6% | $170,821 (Oct 2) | 26 / 21 | – | 38 | ASX +69.8%, HPE +109.8%, TEL +9.3%, QCOM +7.9%, GOOGL −3.4% |
| A1 + trail 15% | $147,466 | +47.47% | 26.1% | $194,705 (Jun 4) | 49 / 46 | 25 trailing-stop exits | 15 | TEL +9.3%, NEE +14.0%, GOOGL −3.4%; 29% cash |
| **A1 + trail 20%** | $148,711 | **+48.71%** | 24.4% | $191,969 (Jun 4) | 42 / 37 | 12 trailing-stop exits | 22 | MSFT +19.1%, TEL +9.3%, NEE +14.0%, QCOM +7.9%, GOOGL −3.4% |
| A1 + trail 25% | $116,573 | +16.57% | 24.6% | $149,197 (Jun 2) | 38 / 33 | 8 trailing-stop exits | 26 | same 5 as trail 20% |
| A1 + QQQ 50 (new) | $77,332 | −22.67% | 36.2% | $118,243 (Jun 1) | 33 / 33 | off 13× / on 13× | 31 (30 while filter off) | all cash |
| **A1 + QQQ 50 (rebuy)** | $70,297 | **−29.70%** | 41.1% | $119,369 (Jun 2) | 86 / 86 | off 13× / on 13×; 60 rebuys | 38 (30 while filter off) | all cash |
| A1 + QQQ 100 (new) | $57,066 | −42.93% | 49.1% | $111,056 (Jun 1) | 41 / 41 | off 8× / on 7× | 23 (21 while filter off) | all cash |
| A1 + QQQ 100 (rebuy) | $81,606 | −18.39% | 25.8% | $110,048 (Jun 1) | 72 / 72 | off 8× / on 7×; 35 rebuys | 27 (21 while filter off) | all cash |
| **A1 + trail 20% + QQQ 50 (rebuy)** | $76,166 | **−23.83%** | 35.7% | $118,476 (Jun 1) | 79 / 79 | 5 trailing-stop exits; off 13× / on 13×; 53 rebuys | 38 (30 while filter off) | all cash |
| **B2 base** (R1) | $106,776 | +6.78% | 41.1% | $168,847 (Jun 22) | 22 / 17 | – | 1 | ASX +52.2%, ARM +26.5%, MSFT +17.0%, NEE +11.8%, CEG −12.9% |
| B2 + trail 15% | $93,079 | −6.92% | 19.7% | $110,556 (Apr 24) | 23 / 21 | 20 trailing-stop exits | 0 | TEL +5.5%, NEE +11.8%; 55% cash |
| **B2 + trail 20%** | $121,296 | **+21.30%** | 22.6% | $150,824 (Jun 1) | 23 / 19 | 13 trailing-stop exits | 0 | MSFT +17.0%, TEL +5.5%, NEE +11.8%, CEG −12.9%; 20% cash |
| B2 + trail 25% | $122,171 | +22.17% | 22.2% | $151,682 (Jun 2) | 22 / 17 | 8 trailing-stop exits | 1 | MSFT, TEL, NEE, MPWR −6.6%, CEG |
| B2 + QQQ 50 (new) | $84,843 | −15.16% | 23.9% | $110,591 (Jun 1) | 15 / 15 | off 13× / on 13× | 8 (all while filter off) | all cash |
| **B2 + QQQ 50 (rebuy)** | $72,478 | **−27.52%** | 38.0% | $116,821 (Jun 22) | 75 / 75 | off 13× / on 13×; 60 rebuys | 8 (all while filter off) | all cash |
| B2 + QQQ 100 (new) | $66,444 | −33.56% | 41.1% | $108,594 (Jan 27) | 18 / 18 | off 8× / on 7× | 5 (all while filter off) | all cash |
| B2 + QQQ 100 (rebuy) | $72,987 | −27.01% | 33.1% | $109,078 (Jun 22) | 51 / 51 | off 8× / on 7×; 35 rebuys | 7 (5 while filter off) | all cash |
| **B2 + trail 20% + QQQ 50 (rebuy)** | $76,929 | **−23.07%** | 31.6% | $112,461 (Apr 24) | 54 / 54 | 6 trailing-stop exits; off 13× / on 13×; 39 rebuys | 8 (all while filter off) | all cash |
| QQQ buy and hold (total return) | $107,098 | +7.10% | 19.9% | Oct 6 | | | | |
| SPY buy and hold (total return) | $107,412 | +7.41% | 11.5% | Oct 6 | | | | |

The main settings are in bold. Skipped signals are broken down by reason in `r2-results.json`.

**The October–November drop, measured from QQQ's Oct 6 high to the Nov 20 low:**

| Run | Change |
|---|---:|
| QQQ | −19.9% |
| SPY | −11.5% |
| A1 base | −41.3% |
| A1 + trail 20% | −13.0% |
| A1 + QQQ 50 (rebuy) | −13.6% |
| A1 + combined | −12.6% |
| B2 base | −36.0% |
| B2 + trail 20% | −8.8% |
| B2 + QQQ 50 (new) | +0.3% |
| B2 + QQQ 50 (rebuy) | −15.6% |
| B2 + combined | −3.8% |

## Observations

1. **Both exits cut the October–November drop, from about −36% to −41% down to roughly −13% or less.** But only the trailing stop improved the final result: A1 went from +13% to +49% and B2 from +7% to +21% at 20%.
   - The trailing stop banked the spring winners near their highs. In A1 it sold MRVL at +181%, HPE at +99% and ASX at +60%. In B2 it sold ARM at +146% and ASX at +44%.
   - It sold them mostly in June–July, so the autumn selloff hit a book that had already taken its profits.
   - At 20%, A1 had already reached its highest value in June ($192k, against $171k in October for the base).
2. **Every QQQ filter version lost money (−15% to −43%), even though it was all cash for the final selloff.** The cost came in the rally and in choppy stretches.
   - The 50-day filter was off at the start and from Feb 26 to Apr 8. That skipped the entries that made A1 (ASX on Feb 6, HPE on Mar 10). By Jun 1 every filter run was at $108k–$119k, against $145k for A1 base.
   - QQQ crossed its average back and forth all year, most of all from July to October: 13 off/on cycles in total at 50 days, 7–8 at 100 days. Each cycle sold at an open after a down close and stopped or rebought after an up close.
   - Rebuying made things worse at 50 days (60 rebuys; A1 −30% against −23%, B2 −28% against −15%) and better at 100 days (A1 −18% against −43%, B2 −27% against −34%). Neither result is positive.
   - The combined run (trail 20% + QQQ 50 rebuy) inherits the filter's losses: −24% (A1) and −23% (B2).
3. **The trailing-stop result depends on the exact setting.**
   - A1: +47% at 15%, +49% at 20%, +17% at 25%. Most of the gap is one stock. At 20%, a trailing exit (COHR, Mar 9) freed a slot the day before the MRVL signal; at 25% COHR held on until Mar 31, so MRVL was never bought.
   - B2: −7% at 15%, +21% at 20%, +22% at 25%. At 15% it sold ASX at −8% in March, before its run. B2 has only 23 signals a year, so freed slots sit in cash (55% cash at the end).
   - The direction (a trailing stop helped) holds at 20% and 25% for both runs. The size swings by about 30 percentage points from one neighbouring setting to the next. The filter result is negative at both 50 and 100 days.
4. **Drawdowns:** the trailing stop cut max drawdown from about 41% to 20–26%. That is better, but still worse than QQQ's 20% and SPY's 11%.
5. **Honest limits:** this is one year with one big selloff, and these exits were chosen after seeing the 2026 chart, which shows a spring rally and an autumn crash.
   - A trailing stop looks good on exactly that shape. A year that grinds up with 20% pullbacks would sell winners on the dips instead.
   - A 50-day filter is known to whipsaw in sideways markets, and 2026 had plenty of that.
   - With only 64 and 23 signals, one or two stocks (MRVL, HPE, ASX, ARM) decide every run.
   - Treat this as a rough look, not evidence that a 20% trailing stop is the right rule. It should be checked on earlier years (2016–2025) before anyone relies on it.
