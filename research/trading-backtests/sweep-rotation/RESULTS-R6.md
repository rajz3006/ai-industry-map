# R6: A1 + 20% trailing stop on the 20 Durable earners, one continuous account (2021-01-04 → 2026-12-04)

Research only. Nothing deployed, nothing under `src/` changed. Run date 2026-12-07.

- **Script:** `r6.ts` (`./run.sh r6.ts`). On its first run it saves QQQ/SPY total-return closes to `data/r6-etf-tr.json`.
- **Outputs:** `r6-results.json` (includes every closed trade), `equity-R6-main.csv` (date, A1trail20, BH20, QQQ, SPY) and equity CSVs for the neighbour runs.
- **Rules:** the R2/R4 baseline.
  - 5 slots, each buy 20% of the previous close's equity, capped by cash.
  - Rule-1 rotation: when the slots are full, sell the weakest holding only if it is below its entry.
  - Same-day signals are ranked by risk in ATR.
  - 20% trail from the highest close, sold at the next open.
  - 5 bps per side.
- **Account:** $100,000 on 2021-01-04, compounding. Positions carry across year ends.
- **Signals:** 115 A signals on the 20 stocks in the period.
- **Baselines:** the 20 are on total return with 5 bps per trade. QQQ and SPY are total return with no costs.

## Summary

| Run | End value | Total return | CAGR | Max drawdown (peak → trough) | Sharpe | Time invested | Trades (trail exits, rotations) | Win rate | Avg win / avg loss |
|---|---:|---:|---:|---|---:|---:|---|---:|---|
| **A1 + trail 20%** | **$706,842** | **+606.8%** | **39.2%** | **26.1% (2021-12-27 → 2022-10-14)** | **1.39** | 84% | 46 (33, 9) | 52% | +71.6% / −8.3% |
| A1 + trail 15% | $456,925 | +356.9% | 29.3% | 19.8% (2021-12-27 → 2022-10-14) | 1.29 | 73% | 53 (44, 7) | 63% | +34.0% / −8.9% |
| A1 + trail 25% | $603,739 | +503.7% | 35.5% | 34.1% (2021-12-27 → 2022-10-14) | 1.23 | 90% | 32 (19, 8) | 41% | +130.2% / −7.9% |
| A1 + trail 20% + vol sizing | $626,986 | +527.0% | 36.4% | 24.1% (2025-01-22 → 2025-04-21) | 1.37 | 83% | 44 (32, 8) | 55% | +71.6% / −8.8% |
| Buy and hold the 20 (no rebalance) | $459,645 | +359.9% | 29.4% | 36.8% (2021-12-27 → 2022-10-14) | 0.98 | 100% | – | – | – |
| Buy and hold the 20 (rebalanced yearly) | $468,159 | +368.4% | 29.8% | 35.5% (2021-12-27 → 2022-10-14) | 0.99 | 100% | – | – | – |
| QQQ | $219,152 | +119.2% | 14.2% | 35.0% (2021-12-27 → 2022-11-03) | 0.69 | 100% | – | – | – |
| SPY | $213,051 | +113.1% | 13.6% | 24.5% (2022-01-03 → 2022-10-12) | 0.84 | 100% | – | – | – |

- **Trades:** the trade count is the number of buys. Win rate and average win/loss cover the closed trades: 42 for the main run.
- **Buy and hold without rebalancing:** this run holds the 19 stocks that traded on Jan 4, 2021; ARM listed in Sep 2023.
- **Buy and hold rebalanced yearly:** this run adds ARM from 2024.

## Return by calendar year, inside the continuous run

| Year | A1 + trail 20% | Buy and hold the 20 | QQQ |
|---|---:|---:|---:|
| 2021 | +47.7% | +51.2% | +29.2% |
| 2022 | −12.9% | −25.2% | −32.5% |
| 2023 | +42.3% | +70.2% | +54.9% |
| 2024 | +56.7% | +55.0% | +25.6% |
| 2025 | +52.0% | +36.7% | +20.8% |
| 2026 (to Dec 4) | +62.0% | +12.9% | +6.9% |

The 2026 figure (+62%) is higher than R4's fresh-start 2026 run (+30%), because positions carried in from 2025.

## Contributors (main run, $ P&L including open positions)

- **Top 5:**
  - ARM +$179.1k
  - TER +$125.7k
  - ANET +$83.8k
  - AMAT +$79.8k
  - EME +$73.9k
- **Bottom 5:**
  - CMI −$30.9k
  - META −$10.1k
  - MSFT −$8.3k
  - AMD −$1.2k
  - CDNS −$0.8k
- **Without the top stocks.** These are re-simulated with those stocks' signals removed, so the freed slots go to other signals.
  - **Without ARM:** $515,046, CAGR 31.9%, max drawdown 26.6%, Sharpe 1.26.
  - **Without ARM, TER and ANET:** $505,771, CAGR 31.5%, max drawdown 21.6%, Sharpe 1.29.
  - Both still beat buy and hold of the 20 ($460k, Sharpe 0.98).

## Holdings on Dec 4

Cash is $138k (20%).

| Stock | Entry date | Entry price | Dec 4 close | Gain | Trail sells after a close below | Value |
|---|---|---:|---:|---:|---:|---:|
| MSFT | 2026-06-29 | $377.69 | $450.00 | +19.1% | $444.64 (1.2% away) | $174.6k |
| TEL | 2026-07-23 | $198.21 | $216.61 | +9.3% | $180.28 | $154.0k |
| TT | 2026-10-30 | $422.21 | $422.35 | +0.0% | $346.82 | $149.5k |
| QCOM | 2026-11-05 | $150.14 | $161.97 | +7.9% | $143.42 | $90.1k |

## Random-entry test

There were 500 seeded runs. Each used 115 entries at random dates and stocks among the 20, with the same rules.

- **Random results:** median end value $310k (10th–90th percentile $208k–$457k), median Sharpe 0.90.
- **The real run:** end value at the **99.6th percentile**, Sharpe at the **99.8th percentile**.

## Observations

1. **On these 20 stocks, the continuous A1 + 20% trail beat buy and hold of the same 20.**
   - $707k against $460k, with a lower worst drawdown (26% against 37%) and a higher Sharpe (1.39 against 0.98).
   - It beat buy and hold in 4 of 6 calendar years. It lagged in 2021 and clearly in 2023 (+42% against +70%), while being about 16% in cash on average.
2. **The edge does not rest on one stock or one setting.**
   - Removing ARM, or ARM + TER + ANET, still leaves about $505–515k with a Sharpe of about 1.3.
   - The 15% and 25% trails and vol sizing all beat buy and hold on Sharpe (1.23–1.37).
   - 20% is the best of the three trail settings, and it was picked after seeing 2026 (R2), so expect less than $707k going forward.
   - The random test compares against random timing in the same 20 stocks, so the 99.6th percentile measures the signal's timing, not the stock selection.
3. **Most of the profit comes from a few big winners held for months.** The average win was +72% against an average loss of −8%, and the win rate was 52%. A year without strong trends among the 20 would look like 2023: positive, but well behind holding.
4. **Limits:**
   - The 20 stocks were picked with Nov-2026 cash-flow data and are today's survivors. Buy and hold of the 20 (+360%) is itself far above QQQ (+119%), which shows how much the stock list flatters every result here.
   - The real-world number would likely be far lower if the list had been chosen in 2021.
   - It is a single 6-year path that includes one bear market (2022).
   - There are no taxes, and fractional shares are assumed.
   - The two "without" runs are re-simulations, not P&L subtractions.
