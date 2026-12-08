# R7: walk-forward test of "A1 + 20% trail on durable earners"

Research only. Nothing deployed, nothing under `src/` changed. Run date 2026-12-07.

**Scripts:**

- `r7-fetch.ts`: downloads SEC EDGAR company facts for all 94 map symbols into `data/r7-facts.json`, trimmed to the tags the screen reads.
- `r7-universe.ts`: builds the point-in-time lists into `data/r7-pit-lists.json`.
- `r7.ts`: the grid, the walk-forward and the baselines. It writes `r7-results.json` and `equity-R7-{2024,2025,2026,2024-2026}.csv`. The CSV columns are date, walkforward, frozen (R6 rules on today's 20), BHpit, QQQ, SPY and frozenPIT.

## R7.1 Point-in-time durable lists

**How the lists were built:**

- The app's own `screenCompany` (`src/lib/balanceScreen/compute.ts`, unchanged) runs on EDGAR facts filtered to those **filed before Jan 1** of the test year. Every XBRL fact carries its real filing date, so no 75-day assumption was needed.
- Debt maturities, leases, interest and the rest are filtered the same way, so nothing had to be approximated.
- Special symbols are skipped, as in `service.ts`. Foreign filers with no US-GAAP facts (ASX, TSM, CCJ, BN) are "Not screened", as they are today.
- **Check:** with a Nov-20-2026 cutoff, the method reproduces today's 20 exactly.

| Test year | Durable earners (list as of Jan 1) | Not in today's 20 | In today's 20 but not durable then |
|---|---|---|---|
| 2024 (20) | AAPL AMAT AMKR ANET APH AVGO CDNS CMI CSCO EME FN GOOGL LRCX MPWR MSFT NVDA QCOM SNPS TEL TER | AMKR APH FN GOOGL SNPS | AMD (leveraged), ARM (no US-GAAP history yet), META (mixed record), PWR (stretched), TT (leveraged) |
| 2025 (19) | AAPL AMAT AMD ANET APH ARM CDNS EME FN GOOGL LRCX META MSFT NVDA QCOM SNPS TEL TER TT | APH FN GOOGL SNPS | AVGO (leveraged), CMI (stretched), CSCO (leveraged), MPWR (peak-cycle), PWR (leveraged) |
| 2026 (21) | AAPL AMAT ANET APH CDNS CMI CSCO EME FIX FN GOOGL LRCX META MPWR MSFT NVDA QCOM SANM TEL TER TT | APH FIX FN GOOGL SANM | AMD (peak-cycle), ARM (stretched), AVGO (leveraged), PWR (stretched) |

About a quarter of the list changes from year to year. ARM, the biggest winner in R6, would not have been on the 2026 list.

## R7.2 Walk-forward

**Grid, declared before running (36 settings):**

- trail 15, 20 or 25%
- 4, 5 or 6 slots
- rotation: swap only losers, or always swap
- signal A or B

**Selection:** at each quarter start, every setting is run on the prior 3 years with that year's point-in-time list, and the best Sharpe wins (tie-break: lower max drawdown).

**Chosen settings per quarter:**

| Quarter | Chosen | Runner-up | Rank of the frozen R6 rule (A, losers, 5 slots, 20%) |
|---|---|---|---:|
| 2024 Q1 | A, losers, 4 slots, 15% (Sh 1.30) | A, always, 4 slots, 15% (1.22) | 9 |
| 2024 Q2 | A, always, 5 slots, 15% (1.41) | A, losers, 4 slots, 20% (1.41) | 4 |
| 2024 Q3 | A, always, 4 slots, 15% (1.37) | A, always, 5 slots, 15% (1.30) | 4 |
| 2024 Q4 | A, always, 6 slots, 20% (1.14) | A, always, 4 slots, 15% (1.13) | 8 |
| 2025 Q1 | A, always, 6 slots, 20% (1.20) | A, losers, 4 slots, 25% (1.17) | 5 |
| 2025 Q2 | A, always, 6 slots, 20% (1.36) | A, losers, 4 slots, 25% (1.29) | 7 |
| 2025 Q3 | A, always, 5 slots, 20% (1.50) | A, always, 6 slots, 20% (1.42) | 15 |
| 2025 Q4 | A, losers, 4 slots, 25% (1.79) | B, always, 4 slots, 20% (1.79) | 21 |
| 2026 Q1 | A, losers, 6 slots, 15% (1.82) | A, losers, 5 slots, 15% (1.77) | 4 |
| 2026 Q2 | A, losers, 5 slots, 15% (1.82) | A, losers, 4 slots, 25% (1.75) | 4 |
| 2026 Q3 | B, losers, 4 slots, 20% (1.90) | A, always, 6 slots, 25% (1.87) | 13 |
| 2026 Q4 | A, losers, 5 slots, 20% (1.73) | A, losers, 5 slots, 15% (1.72) | **1** |

**Stability:**

- **Stable:** signal A was chosen in 11 of 12 quarters.
- **Not stable:** the trail percentage, slot count and rotation rule change almost every quarter.
- **Why:** the top settings differ by only about 0.05–0.1 Sharpe, so the grid is flat. There is little to optimise, and the choice is mostly noise.

## Results per test period

Each test period starts with $100k in cash. Cells show return / max drawdown / Sharpe.

| Run | 2026 (main) | 2024 | 2025 | 2024 → 2026 continuous |
|---|---|---|---|---|
| **Walk-forward** | **−4.5% / 14.0% / −0.18** | 32.5% / 11.2% / 1.78 | 71.8% / 13.6% / 2.21 | **121.2% / 24.3% / 1.25** |
| Frozen R6 rules, point-in-time list | −3.4% / 16.2% / −0.06 | 16.7% / 11.9% / 1.19 | 67.8% / 13.7% / 2.19 | 109.5% / 22.8% / 1.21 |
| Frozen R6 rules, today's 20 (hindsight) | 30.4% / 20.3% / 1.19 | 21.1% / 8.8% / 1.45 | 61.5% / 17.1% / 1.87 | 178.7% / 23.7% / 1.44 |
| Buy and hold of the point-in-time list | 6.6% / 32.0% / 0.38 | 37.5% / 18.8% / 1.31 | 41.6% / 31.3% / 1.23 | 114.6% / 32.0% / 0.95 |
| QQQ | 7.1% / 19.9% / 0.43 | 27.7% / 13.6% / 1.46 | 21.0% / 22.8% / 0.93 | 64.9% / 22.8% / 0.89 |
| SPY | 7.4% / 11.5% / 0.58 | 25.6% / 8.4% / 1.88 | 18.0% / 18.8% / 0.95 | 59.1% / 18.8% / 1.07 |
| Walk-forward vs random entries (percentile of return / of Sharpe) | 61 / 57 | 96 / 98 | 94 / 72 | 98 / 97 |

**About the random test:**

- It used 500 runs with the same quarterly settings and the same number of entries per quarter. The entries were at random dates and stocks from the point-in-time list.
- Median random return: −7.1% (2026), +8.3% (2024), +44.3% (2025) and +41.4% (2024 → 2026).

**What hindsight was worth.** Compare the frozen R6 rules on today's 20 with the walk-forward:

- **2026:** +30.4% against −4.5%, about **35 points**.
- **2024 → 2026:** +178.7% against +121.2%, about **57 points**.
- **The source of the gap:** nearly all of it comes from the stock list (ARM, AVGO, AMD and PWR were not durable on the dates that mattered). Very little comes from the settings. Frozen rules on the point-in-time list sit close to the walk-forward in every period.

## Verdict

- **2026, the main test: no, it did not beat buy and hold or QQQ without hindsight.**
  - The walk-forward lost −4.5%, against +6.6% for buy and hold of the point-in-time list and +7.1% for QQQ. It was only at the 61st percentile against random entries.
  - It did keep max drawdown at 14%, against 32% for buy and hold and 20% for QQQ.
  - R6's +30% in 2026 depended on knowing today's list.
- **Over 2024 → 2026 continuous: yes, on a risk-adjusted basis, and narrowly on return.**
  - +121%, against +115% for buy and hold of the point-in-time list and +65% for QQQ.
  - Max drawdown 24% against 32% for buy and hold, and Sharpe 1.25 against 0.95 and 0.89.
  - 98th percentile against random entries.
  - Almost all of the gain came from 2025 (+72%). 2024 trailed buy and hold on return (+32.5% vs +37.5%).
- **Takeaways:**
  - The settings grid adds nothing reliable, so keep the simple frozen rule.
  - The edge, where there is one, is mostly a smoother ride than holding the same list: lower drawdown and similar return.
  - The R6 headline ($707k) is not a fair expectation. The realistic figure without hindsight is closer to "about buy-and-hold return with about a quarter less drawdown", and some years lose money while the market is up.
- **Limits:**
  - Three test years, with only 7–13 buys a year.
  - The map itself is today's stock list (survivorship).
  - The point-in-time lists rely on EDGAR's current facts files filtered by filing date; restated values are handled by the filing date.

## 2026 walk-forward: what happened

These tables come from `r7-2026-trades.ts`, which writes `r7-2026-trades.json`. It re-runs the 2026 walk-forward account with the same quarterly settings:

- Q1: A, losers, 6 slots, 15%
- Q2: A, losers, 5 slots, 15%
- Q3: B, losers, 4 slots, 20%
- Q4: A, losers, 5 slots, 20%

All prices include 5 bps slippage. Buy and hold here has no entry cost, so it shows +6.7%, against +6.6% in the table above.

Walk-forward end $95,527 (-4.5%), frozen end $96,597 (-3.4%), buy and hold of the 21 +6.7%, QQQ +7.1%.

**1. Every trade (walk-forward)**

| Stock | Bought | Price | Sold | Price | Reason | Gain | P&L |
|---|---|---:|---|---:|---|---:|---:|
| APH | 2026-01-07 | 69.86 | 2026-02-05 | 64.72 | trailing stop | -7.4% | −$1.2k |
| CDNS | 2026-01-07 | 314.55 | 2026-02-04 | 269.74 | trailing stop | -14.2% | −$2.4k |
| GOOGL | 2026-02-06 | 327.34 | 2026-03-30 | 276.28 | trailing stop | -15.6% | −$2.5k |
| TER | 2026-03-10 | 295.09 | 2026-04-30 | 326.84 | trailing stop | +10.8% | +$1.7k |
| MSFT | 2026-06-01 | 465.07 | 2026-06-12 | 391.23 | trailing stop | -15.9% | −$3.0k |
| MSFT | 2026-06-29 | 377.69 | – | 450.00 | still open | +19.1% | +$3.5k |
| TEL | 2026-07-28 | 205.26 | – | 216.61 | still open | +5.5% | +$1.3k |
| CDNS | 2026-10-28 | 341.90 | 2026-11-05 | 321.88 | rotated out | -5.9% | −$1.2k |
| TT | 2026-10-30 | 422.21 | 2026-11-10 | 420.35 | rotated out | -0.4% | −$0.1k |
| FN | 2026-11-04 | 351.47 | 2026-11-23 | 330.37 | trailing stop | -6.0% | −$0.6k |
| QCOM | 2026-11-05 | 150.14 | – | 161.97 | still open | +7.9% | +$1.5k |
| MPWR | 2026-11-10 | 1366.18 | 2026-11-23 | 1310.07 | trailing stop | -4.1% | −$0.8k |
| GOOGL | 2026-12-01 | 295.44 | – | 285.39 | still open | -3.4% | −$0.7k |

**2. P&L by stock:** CDNS −$3.6k, GOOGL −$3.2k, APH −$1.2k, MPWR −$0.8k, FN −$0.6k, TT −$0.1k, MSFT +$0.5k, TEL +$1.3k, QCOM +$1.5k, TER +$1.7k. Biggest losers: CDNS −$3.6k, GOOGL −$3.2k, APH −$1.2k. Biggest winners: TER +$1.7k, QCOM +$1.5k, TEL +$1.3k.

**3. Month by month**

| Month | Walk-forward | Buy and hold of the 21 | QQQ | Avg invested |
|---|---:|---:|---:|---:|
| 2026-01 | -0.4% | +5.4% | +1.4% | 29% |
| 2026-02 | -3.9% | +3.8% | -2.3% | 17% |
| 2026-03 | -1.7% | -7.0% | -4.8% | 26% |
| 2026-04 | +1.7% | +23.8% | +15.7% | 19% |
| 2026-05 | +0.0% | +6.7% | +10.6% | 0% |
| 2026-06 | -3.4% | +5.2% | -0.1% | 10% |
| 2026-07 | +4.9% | -11.5% | -6.6% | 25% |
| 2026-08 | +2.1% | -1.7% | +4.2% | 49% |
| 2026-09 | +0.9% | +5.5% | +3.3% | 49% |
| 2026-10 | -0.8% | -13.9% | -6.7% | 53% |
| 2026-11 | -0.2% | -4.6% | -4.7% | 92% |
| 2026-12 | -3.4% | +0.2% | -0.6% | 91% |

**4. Skipped signals and their next 20 sessions (entry open → close 20 sessions later)**

| Entry | Stock | Type | Why skipped | +20 sessions |
|---|---|---|---|---:|
| 2026-01-12 | CDNS | B | type B not used this quarter | -8.2% |
| 2026-01-13 | APH | B | type B not used this quarter | -1.5% |
| 2026-07-02 | MSFT | B | already held | +20.9% |
| 2026-07-23 | TEL | A | type A not used this quarter | +1.2% |
| 2026-08-05 | CMI | A | type A not used this quarter | -14.6% |
| 2026-10-28 | TEL | A | already held | -8.1% |
| 2026-11-12 | MPWR | B | type B not used this quarter | -6.6% |

**5. Buy and hold of the 21: contribution by stock (points of the +6.7% total; * = never owned by the walk-forward)**

ANET* +47% (+2.2), CSCO* +46% (+2.2), MPWR +44% (+2.1), AAPL* +28% (+1.3), AMAT* +20% (+1.0), FIX* +18% (+0.9), APH +14% (+0.7), TER +14% (+0.7), TT +7% (+0.3), LRCX* +7% (+0.3), EME* +5% (+0.2), SANM* -3% (-0.2), META* -4% (-0.2), MSFT -4% (-0.2), QCOM -4% (-0.2), CDNS -6% (-0.3), TEL -6% (-0.3), GOOGL -9% (-0.4), CMI* -14% (-0.6), NVDA* -26% (-1.2), FN -33% (-1.6).
Stocks never owned: +5.9 points; stocks owned at some point: +0.8 points.

**6. Walk-forward vs frozen rule (A losers 5 slots 20%) — trades only in one of them**

| Run | Stock | Bought | Sold | Reason | Gain | P&L |
|---|---|---|---|---|---:|---:|
| walk-forward only | TEL | 2026-07-28 | – | still open | +5.5% | +$1.3k |
| frozen only | TEL | 2026-07-23 | – | still open | +9.3% | +$1.8k |
| frozen only | CMI | 2026-08-05 | 2026-09-29 | trailing stop | -19.3% | −$4.1k |
| both, different exit | CDNS | 2026-01-07 | WF 2026-02-04 (trailing stop) vs frozen 2026-07-20 (trailing stop) | | -14.2% vs +5.8% | −$2.4k vs +$1.2k |
| both, different exit | GOOGL | 2026-02-06 | WF 2026-03-30 (trailing stop) vs frozen 2026-07-24 (trailing stop) | | -15.6% vs -2.8% | −$2.5k vs −$0.5k |
| both, different exit | MSFT | 2026-06-01 | WF 2026-06-12 (trailing stop) vs frozen 2026-06-23 (trailing stop) | | -15.9% vs -20.0% | −$3.0k vs −$4.3k |

Frozen P&L by stock: CMI −$4.1k, APH −$1.5k, GOOGL −$1.2k, MPWR −$0.8k, FN −$0.7k, MSFT −$0.4k, TT −$0.1k, CDNS −$0.1k, QCOM +$1.5k, TEL +$1.8k, TER +$2.1k.

**7. Causes of the loss:**

| # | Cause | Evidence |
|---|---|---|
| 1 | Few signals, so the account sat mostly in cash through the spring rally | Only 13 buys all year. Average invested was 0–29% from Jan to Jul. April: account +1.7% vs buy and hold +23.8% (19% invested). May: 0% invested. |
| 2 | The stocks that made buy and hold's gain never gave a usable signal | ANET, CSCO, AAPL, AMAT and FIX were never owned and supplied +5.9 of the +6.7 points. Skipped signals did not include big winners: their next 20 sessions were mostly negative. |
| 3 | The trades it did take were mostly losers, and the 15% trail cut them early | 8 of 13 trades lost. CDNS, GOOGL and MSFT were stopped at −14% to −16% in H1. Under the 20% trail, CDNS would have ended +5.8% and GOOGL −2.8%. |
| 4 | It was only fully invested at the end of the year, into the selloff | Invested 92% in November–December. December so far −3.4% (GOOGL, MPWR, FN). |
| – | Settings switches vs the frozen rule | Net −$1.1k. The 15% trail cost about $5.6k on CDNS and GOOGL. Using B in Q3 avoided CMI (−$4.1k). The 15% trail saved $1.3k on MSFT. |
