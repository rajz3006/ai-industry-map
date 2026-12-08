# R5: results by cash-flow type, 2021–2026

Research only. Nothing deployed, nothing under `src/` changed. Run date 2026-12-07.

- **Scripts:** `r5-events.ts` builds the type A and B events for 2021-01-01 → 2026-12-04 in `data/events-ab-2021-2026.json`. Its 2026 subset matches `data/events.json`, 87 of 87. `r5.ts` runs everything (`./run.sh r5.ts`) and writes the numbers to `r5-results.json`.
- **Groups:** the `tier` in `reports/earners-vs-borrowers-v2-2026-11-19.json`. TCEHY has no data and drops out. CBRS and SPCX have data, but only from their listing, so they enter only in the years they trade. Signals are found per stock, and each group is its own universe.
- **Years:** 2021–2025 and 2026 to Dec 4. Each year starts fresh with $100k.
- **Costs and fills:** 5 bps per side, next-open fills, decisions on the close.

**The strategies:**

- **S0:** equal-weight buy and hold of the stocks that trade on the first session. Total-return closes, from the first close to the last close.
- **S1:** 1/N per stock at the first close (split-adjusted). Each stock has a 20% trailing stop from its highest close since (re)entry. It buys back at the next open after a close above the previous 20 closes, using that stock's own slot cash. "S1n" is the same with 50 closes.
- **S2:** A1 + 20% trailing stop (the R2/R4 rules, 5 slots).
- **S3:** B2 + 20% trailing stop.
- **S4:** the S2 rules with random entries, the same count, on random dates and stocks of the group. 200 seeded runs per group-year; the median is shown. "S2 pctile" is S2's return percentile among the random runs, averaged over the years that had signals.

## Cross-group summary

Each cell is the average yearly return / the worst max drawdown of the 6 years.

| Group | n | S0 avg/yr / worst DD | S1 (20d) | S2 A1+trail | S3 B2+trail | S4 random median | S2 avg random pctile | Signals A/B 2021…2026 |
|---|---:|---|---|---|---|---|---:|---|
| Durable earner | 20 | 34% / 34% | 26% / 35% | 32% / 23% | 19% / 23% | 16% / 29% | 80 | 20/13, 33/9, 23/9, 7/2, 20/6, 12/5 |
| Earner, leveraged | 16 | 29% / 40% | 22% / 35% | 21% / 41% | 11% / 15% | 13% / 29% | 60 | 12/6, 22/5, 15/7, 14/11, 23/9, 13/4 |
| Earner, peak-cycle risk | 10 | 66% / 60% | 54% / 37% | 40% / 21% | -2% / 5% | 18% / 18% | 46 | 7/1, 4/1, 3/0, 4/1, 10/1, 3/1 |
| Stretched (capex eats the cash) | 7 | 49% / 51% | 35% / 39% | 35% / 20% | 9% / 14% | 12% / 17% | 64 | 4/1, 3/1, 8/5, 12/8, 6/1, 3/1 |
| Borrower, debt-funded | 5 | 26% / 55% | 21% / 39% | -0% / 14% | 1% / 8% | 3% / 11% | 41 | 3/2, 4/0, 4/2, 2/0, 4/1, 4/2 |
| Borrower, pre-profit | 13 | 59% / 70% | 46% / 43% | 32% / 29% | 12% / 17% | 12% / 29% | 64 | 6/4, 8/3, 12/5, 13/4, 12/6, 12/3 |
| Special (FCF screen does not apply) | 13 | 18% / 27% | 10% / 33% | 10% / 20% | 6% / 14% | 7% / 20% | 63 | 10/3, 11/6, 12/7, 16/10, 19/5, 8/3 |
| Not screened | 9 | 27% / 43% | 12% / 48% | 12% / 27% | 5% / 12% | 1% / 21% | 67 | 2/1, 5/2, 2/0, 2/1, 7/2, 9/4 |

## Observations

1. **Buy and hold (S0) had the highest average yearly return in every group.** No timing or signal strategy beat it on average return anywhere, and S2 beat S0 in at most 3 of 6 years in any group. Part of this is survivorship: these are today's stocks, so holding them looks good by construction.
2. **The signal adds something only in the Durable-earner group.**
   - There, S2 made 32%/yr against 34% for buy and hold, with a lower worst drawdown (23% against 34%) and the best average Sharpe in the study (1.34 against 1.18).
   - It sat at the 80th percentile against random entries on average, and at the 82nd–96th in 5 of the 6 years.
   - In every other group, S2 sits at the 41st–67th percentile of random, which is no edge. In Borrower, debt-funded, S2 made about 0%/yr.
   - So cash-flow quality does seem to matter, but this rests on one group of 20 stocks with tiers chosen using Nov-2026 data.
3. **S2 against S1 (the same idea without a signal):** S2 only matches or beats S1 on return in Durable (32% vs 26%) and Stretched (35% vs 35%). S1 is higher in the other 6 groups.
   - S2's lower drawdowns in the small groups mostly come from sitting in cash.
   - Peak-cycle, Stretched and Debt-funded produce only 2–12 A signals a year, so most of the 5 slots stay empty.
4. **Best return per unit of drawdown (average yearly return ÷ worst drawdown):**
   - S2 in Peak-cycle (40/21 ≈ 1.9), S2 in Stretched (35/20 ≈ 1.75) and S2 in Durable (32/23 ≈ 1.4).
   - For comparison: S1n in Peak-cycle about 1.4, S0 in Durable about 1.0, and S0 in Peak-cycle about 1.1.
   - Only the Durable case also beats random entries. The Peak-cycle and Stretched ratios come from low exposure plus luck (46th and 64th percentile against random).
5. **S1, a trailing stop plus breakout re-entry with no signal, cost return in every group.** It beat S0 in only 0–1 of 6 years.
   - It did cut drawdown in the volatile groups: Peak-cycle 60% → 37%, Pre-profit 70% → 43%, Debt-funded 55% → 39%.
   - S3 (B2) had the smallest drawdowns, because it is mostly in cash, but its returns were weak (−2% to 19%/yr).
6. **Limits:**
   - The tiers come from Nov-2026 data, which is hindsight.
   - The stock list is today's map, which means survivorship bias.
   - The groups of 5–10 stocks give 2–12 signals a year, so one stock can decide a year.
   - S2's drawdown advantage partly reflects how much cash it holds.
   - Treat the Durable-earner result as a hypothesis to check on another stock list, not as a finding.

## Per group (every strategy and year)

Rows give return per year; then average yearly return, worst year, worst max drawdown, average Sharpe, and the number of years beating S0.

### Durable earner (20 stocks: MSFT META AAPL NVDA AVGO AMD ARM QCOM CDNS CSCO AMAT LRCX ANET MPWR TER TEL TT CMI EME PWR)

Signals A/B per year: 2021 20/13, 2022 33/9, 2023 23/9, 2024 7/2, 2025 20/6, 2026 12/5. S2 percentile vs random per year: 83 / 90 / 39 / 82 / 96 / 92 (avg 80).

| Strategy | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Avg/yr | Worst yr | Max DD | Avg Sharpe | Yrs > S0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S0 buy & hold | 51% | -25% | 75% | 46% | 37% | 17% | 33.5% | -25% | 34% | 1.18 | – |
| S1 trail+20d re-entry | 44% | -31% | 64% | 38% | 32% | 8% | 26.1% | -31% | 35% | 1.00 | 0/6 |
| S1n trail+50d re-entry | 43% | -28% | 63% | 39% | 20% | 10% | 24.5% | -28% | 29% | 0.89 | 0/6 |
| S2 A1+trail20 | 48% | -7% | 39% | 21% | 62% | 30% | 32.1% | -7% | 23% | 1.34 | 3/6 |
| S3 B2+trail20 | 40% | -18% | 22% | 14% | 26% | 33% | 19.3% | -18% | 23% | 1.24 | 2/6 |
| S4 random (median) | 33% | -18% | 44% | 11% | 24% | 0% | 15.6% | -18% | 29% | 0.81 | 1/6 |

### Earner, leveraged (16 stocks: BABA MRVL INTC SNPS DELL HPE VST TLN KLAC APH ENTG GLW ETN JCI CAT GNRC)

Signals A/B per year: 2021 12/6, 2022 22/5, 2023 15/7, 2024 14/11, 2025 23/9, 2026 13/4. S2 percentile vs random per year: 86 / 3 / 84 / 47 / 56 / 87 (avg 60).

| Strategy | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Avg/yr | Worst yr | Max DD | Avg Sharpe | Yrs > S0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S0 buy & hold | 38% | -22% | 44% | 42% | 38% | 33% | 28.7% | -22% | 40% | 1.06 | – |
| S1 trail+20d re-entry | 32% | -27% | 36% | 31% | 21% | 37% | 21.7% | -27% | 35% | 0.88 | 1/6 |
| S1n trail+50d re-entry | 31% | -23% | 32% | 30% | 16% | 29% | 19.1% | -23% | 28% | 0.75 | 0/6 |
| S2 A1+trail20 | 33% | -34% | 40% | 13% | 18% | 57% | 21.1% | -34% | 41% | 0.83 | 1/6 |
| S3 B2+trail20 | 40% | -14% | 24% | 7% | 20% | -11% | 11.0% | -14% | 15% | 0.45 | 2/6 |
| S4 random (median) | 20% | -17% | 29% | 15% | 15% | 18% | 13.2% | -17% | 29% | 0.70 | 1/6 |

### Earner, peak-cycle risk (10 stocks: MU CRDO ALAB VRT GEV WDC SNDK STX BE FIX)

Signals A/B per year: 2021 7/1, 2022 4/1, 2023 3/0, 2024 4/1, 2025 10/1, 2026 3/1. S2 percentile vs random per year: 22 / 38 / 30 / 33 / 100 / 53 (avg 46).

| Strategy | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Avg/yr | Worst yr | Max DD | Avg Sharpe | Yrs > S0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S0 buy & hold | 42% | -32% | 82% | 86% | 156% | 63% | 66.3% | -32% | 60% | 1.29 | – |
| S1 trail+20d re-entry | 31% | -35% | 68% | 65% | 132% | 63% | 53.9% | -35% | 37% | 1.25 | 0/6 |
| S1n trail+50d re-entry | 33% | -33% | 64% | 47% | 106% | 66% | 47.3% | -33% | 34% | 1.11 | 1/6 |
| S2 A1+trail20 | -4% | -7% | 5% | 2% | 245% | -2% | 40.1% | -7% | 21% | 0.55 | 2/6 |
| S3 B2+trail20 | -5% | -3% | 0% | -3% | 0% | -2% | -2.1% | -5% | 5% | -0.66 | 1/6 |
| S4 random (median) | 4% | -5% | 10% | 10% | 90% | -2% | 17.8% | -5% | 18% | 0.64 | 1/6 |

### Stretched (capex eats the cash) (7 stocks: GOOGL CEG TTMI CLS JBL MOD SANM)

Signals A/B per year: 2021 4/1, 2022 3/1, 2023 8/5, 2024 12/8, 2025 6/1, 2026 3/1. S2 percentile vs random per year: 5 / 22 / 98 / 94 / 100 / 63 (avg 64).

| Strategy | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Avg/yr | Worst yr | Max DD | Avg Sharpe | Yrs > S0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S0 buy & hold | 33% | 14% | 77% | 82% | 98% | -10% | 48.9% | -10% | 51% | 1.38 | – |
| S1 trail+20d re-entry | 31% | -3% | 58% | 64% | 76% | -16% | 35.0% | -16% | 39% | 1.17 | 0/6 |
| S1n trail+50d re-entry | 33% | -10% | 52% | 54% | 63% | 7% | 33.3% | -10% | 22% | 1.19 | 2/6 |
| S2 A1+trail20 | -3% | -2% | 63% | 41% | 116% | -3% | 35.2% | -3% | 20% | 0.94 | 2/6 |
| S3 B2+trail20 | -0% | -3% | 26% | 15% | 20% | -3% | 9.3% | -3% | 14% | 0.35 | 1/6 |
| S4 random (median) | 7% | 4% | 25% | 19% | 23% | -5% | 12.3% | -5% | 17% | 0.72 | 1/6 |

### Borrower, debt-funded (5 stocks: AMZN ORCL NBIS AMKR FN)

Signals A/B per year: 2021 3/2, 2022 4/0, 2023 4/2, 2024 2/0, 2025 4/1, 2026 4/2. S2 percentile vs random per year: 73 / 7 / 6 / 88 / 31 / 43 (avg 41).

| Strategy | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Avg/yr | Worst yr | Max DD | Avg Sharpe | Yrs > S0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S0 buy & hold | 41% | -15% | 45% | 27% | 71% | -16% | 25.6% | -16% | 55% | 0.87 | – |
| S1 trail+20d re-entry | 37% | -29% | 44% | 15% | 59% | 2% | 21.3% | -29% | 39% | 0.70 | 1/6 |
| S1n trail+50d re-entry | 31% | -30% | 29% | 11% | 38% | 11% | 15.0% | -30% | 35% | 0.52 | 1/6 |
| S2 A1+trail20 | 7% | -11% | -4% | 8% | -0% | -3% | -0.5% | -11% | 14% | 0.19 | 2/6 |
| S3 B2+trail20 | 3% | 0% | 3% | 0% | 2% | -1% | 1.3% | -1% | 8% | 0.27 | 2/6 |
| S4 random (median) | 5% | -4% | 10% | 3% | 9% | -2% | 3.4% | -4% | 11% | 0.35 | 2/6 |

### Borrower, pre-profit (13 stocks: CRWV BIDU SMCI APLD IREN CIFR COHR CORZ VNET GLXY WULF HUT AAOI)

Signals A/B per year: 2021 6/4, 2022 8/3, 2023 12/5, 2024 13/4, 2025 12/6, 2026 12/3. S2 percentile vs random per year: 70 / 10 / 71 / 98 / 54 / 80 (avg 64).

| Strategy | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Avg/yr | Worst yr | Max DD | Avg Sharpe | Yrs > S0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S0 buy & hold | -10% | -51% | 291% | 55% | 100% | -33% | 58.8% | -51% | 70% | 0.59 | – |
| S1 trail+20d re-entry | 4% | -42% | 202% | -5% | 120% | -1% | 46.3% | -42% | 43% | 0.47 | 4/6 |
| S1n trail+50d re-entry | 24% | -39% | 101% | 24% | 94% | 8% | 35.4% | -39% | 40% | 0.49 | 3/6 |
| S2 A1+trail20 | 4% | -24% | 48% | 109% | 55% | -2% | 31.6% | -24% | 29% | 0.46 | 4/6 |
| S3 B2+trail20 | 1% | -11% | -7% | 29% | 54% | 3% | 11.5% | -11% | 17% | 0.22 | 3/6 |
| S4 random (median) | -1% | -14% | 30% | 21% | 51% | -17% | 11.9% | -17% | 29% | 0.29 | 3/6 |

### Special (FCF screen does not apply) (13 stocks: EQIX DLR ETR NEE D AEP APO BX GS OWL BLK KKR IRM)

Signals A/B per year: 2021 10/3, 2022 11/6, 2023 12/7, 2024 16/10, 2025 19/5, 2026 8/3. S2 percentile vs random per year: 87 / 52 / 89 / 67 / 80 / 1 (avg 63).

| Strategy | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Avg/yr | Worst yr | Max DD | Avg Sharpe | Yrs > S0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S0 buy & hold | 46% | -16% | 26% | 44% | 3% | 4% | 17.7% | -16% | 27% | 1.11 | – |
| S1 trail+20d re-entry | 40% | -30% | 15% | 36% | -2% | 2% | 10.1% | -30% | 33% | 0.65 | 0/6 |
| S1n trail+50d re-entry | 39% | -31% | 15% | 33% | -7% | -0% | 7.9% | -31% | 32% | 0.39 | 0/6 |
| S2 A1+trail20 | 34% | -14% | 23% | 28% | 5% | -14% | 10.4% | -14% | 20% | 0.51 | 2/6 |
| S3 B2+trail20 | 19% | -8% | 6% | 25% | 1% | -6% | 6.0% | -8% | 14% | 0.36 | 1/6 |
| S4 random (median) | 22% | -14% | 13% | 24% | -3% | -3% | 6.8% | -14% | 20% | 0.49 | 1/6 |

### Not screened (9 stocks: SPCX CBRS TSM ASML ASX OKLO CCJ BN GDS)

Signals A/B per year: 2021 2/1, 2022 5/2, 2023 2/0, 2024 2/1, 2025 7/2, 2026 9/4. S2 percentile vs random per year: 77 / 43 / 98 / 27 / 99 / 57 (avg 67).

| Strategy | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Avg/yr | Worst yr | Max DD | Avg Sharpe | Yrs > S0 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S0 buy & hold | 21% | -28% | 32% | 64% | 78% | -7% | 26.6% | -28% | 43% | 0.75 | – |
| S1 trail+20d re-entry | 12% | -45% | 25% | 24% | 52% | 3% | 11.9% | -45% | 48% | 0.33 | 1/6 |
| S1n trail+50d re-entry | 20% | -25% | 30% | 13% | 33% | 5% | 12.6% | -25% | 27% | 0.42 | 2/6 |
| S2 A1+trail20 | 3% | -9% | 16% | -2% | 74% | -10% | 11.6% | -10% | 27% | 0.43 | 1/6 |
| S3 B2+trail20 | -0% | -6% | 0% | 3% | 25% | 5% | 4.6% | -6% | 12% | 0.21 | 2/6 |
| S4 random (median) | -0% | -8% | 3% | 1% | 20% | -12% | 0.6% | -12% | 21% | 0.06 | 1/6 |
