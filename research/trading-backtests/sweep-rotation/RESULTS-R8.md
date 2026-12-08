# R8: forward test of fixes (point-in-time durable lists, 2024–2026)

Research only. Nothing deployed, nothing under `src/` changed. Run date 2026-12-07.

**Files:**

- `r8.ts` (`./run.sh r8.ts`) runs everything.
- It writes `r8-results.json` and `equity-R8-2024-2026.csv` (date, F0, F1, F2, F3, F4, BH, QQQ).

**Common setup:**

- Each test year uses the R7 point-in-time list as of Jan 1, built from EDGAR facts filed before that date. Names dropped from the list are sold at the first open of the year.
- 5 bps per side, next-open fills, decisions on the close.

**Rules, fixed before running:**

- **F0:** A signals, 5 slots of 20%, swap only losers, 20% trailing stop, cash earns 0.
- **F1:** F0, with idle cash held in an equal-weight "core" of the point-in-time list.
  - The core is rebalanced at the first open of each month.
  - A signal buy (20% of total equity) is paid from cash first, then by selling the core pro rata at the same open.
  - Money from any slot sale goes into the core at the next open.
  - The core includes names that are also held in a slot.
- **F2:** F1 with QQQ as the core.
- **F3:** at the first open of each month, rank the list by the return from 12 months ago to 1 month ago, and hold the top 5 at 20% each.
  - A holding is kept while it stays in the top 7.
  - 20% trailing stop. Cash from a stop waits until the next month.
- **F4:** F3 with the list core.
- **W1 / W3 / W5:** the R7 walk-forward (36-setting grid, re-tuned each quarter) with a 1-, 3- or 5-year training window.
  - The events start in 2021, so the "5-year" window is 3 years for 2024 Q1, about 4 years in 2025, and 5 years from 2026 Q1.

**Checks:** F0 reproduces R7's frozen point-in-time run (2026 −3.4%, 2024–2026 +109.5%). W3 reproduces R7's walk-forward (−4.5%, +121.2%).

**Prices:** slots and the core trade split-adjusted prices, with no dividends. Buy and hold (BH), QQQ and SPY are total return.

## Results

Cells show return / max drawdown / Sharpe. "Inv" is the average % invested and "Buys" the number of slot buys, both for the 2024–2026 continuous account.

| Run | 2024 | 2025 | 2026 (to Dec 4) | 2024 → 2026 continuous | Inv | Buys |
|---|---|---|---|---|---:|---:|
| F0 frozen | +16.7 / 11.9 / 1.19 | +67.8 / 13.7 / 2.19 | −3.4 / 16.2 / −0.06 | +109.5 / 22.8 / 1.21 | 73% | 28 |
| **F1 + list core** | +32.8 / 12.2 / 1.78 | +50.4 / 34.1 / 1.33 | **+8.6 / 19.7 / 0.40** | **+179.3 / 29.3 / 1.33** | 100% | 28 |
| F2 + QQQ core | +27.2 / 12.0 / 1.61 | +53.0 / 27.4 / 1.53 | +4.2 / 17.7 / 0.35 | +162.0 / 26.6 / 1.34 | 100% | 28 |
| F3 top-5 strength | +69.3 / 18.9 / 1.76 | +7.5 / 39.6 / 0.36 | −2.5 / 49.1 / 0.12 | +85.2 / 49.0 / 0.75 | 88% | 66 |
| F4 F3 + list core | +71.8 / 19.8 / 1.76 | +13.0 / 43.1 / 0.49 | −6.4 / 53.4 / 0.08 | +90.8 / 53.4 / 0.74 | 99% | 66 |
| W1 (1-year window) | +24.3 / 10.6 / 1.73 | +47.6 / 14.9 / 2.17 | −0.7 / 12.4 / 0.06 | +111.9 / 16.0 / 1.26 | 70% | 17 |
| W3 (R7) | +32.5 / 11.2 / 1.78 | +71.8 / 13.6 / 2.21 | −4.5 / 14.0 / −0.18 | +121.2 / 24.3 / 1.25 | 70% | 32 |
| W5 | +23.0 / 10.5 / 1.52 | +73.7 / 18.0 / 2.23 | −3.4 / 18.1 / −0.02 | +102.4 / 25.9 / 1.15 | 73% | 23 |
| BH, point-in-time list (rebalanced yearly) | +37.5 / 18.8 / 1.31 | +41.6 / 31.3 / 1.23 | +6.6 / 32.0 / 0.38 | +114.6 / 32.0 / 0.95 | 100% | – |
| QQQ | +27.7 / 13.6 / 1.46 | +21.0 / 22.8 / 0.93 | +7.1 / 19.9 / 0.43 | +64.9 / 22.8 / 0.89 | 100% | – |
| SPY | +25.6 / 8.4 / 1.88 | +18.0 / 18.8 / 0.95 | +7.4 / 11.5 / 0.58 | +59.1 / 18.8 / 1.07 | 100% | – |

### Start date matters a lot

The same calendar year looks very different depending on what the account holds on Jan 1.

| Year inside the continuous account | F0 | F1 | F2 | F3 | F4 | BH | QQQ |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2024 | +16.7% | +32.8% | +27.2% | +69.3% | +71.8% | +37.5% | +27.7% |
| 2025 | +51.3% | +56.8% | +53.5% | +8.5% | +14.2% | +42.0% | +20.8% |
| 2026 | +18.7% | +34.1% | +34.2% | +0.8% | −2.8% | +9.9% | +6.9% |

- **Fresh vs carried start in 2026:** a fresh start in cash gives F0 −3.4%. The continuous account gives F0 +18.7%, because it entered 2026 already holding TER, GOOGL, QCOM, AMAT and APH, bought in 2025.
- **The month-by-month table below uses the fresh start.**

## Does F1/F2 fix the 2026 cash drag? Yes

2026 month by month (fresh start):

| Month | F0 | F1 | F2 | F3 | BH | QQQ |
|---|---:|---:|---:|---:|---:|---:|
| Jan | −0.5% | +4.6% | −0.2% | +11.5% | +5.3% | +1.4% |
| Feb | −2.7% | −0.6% | −4.1% | +7.4% | +3.8% | −2.3% |
| Mar | −2.9% | −6.7% | −5.0% | −10.1% | −7.0% | −4.8% |
| **Apr** | +11.7% | **+21.8%** | +18.4% | +23.3% | **+23.8%** | +15.7% |
| **May** | +2.5% | **+6.7%** | +8.7% | +6.8% | **+6.7%** | +10.6% |
| **Jun** | −5.5% | **−4.5%** | −5.6% | +21.2% | **+5.2%** | −0.1% |
| Jul | +0.6% | −2.9% | −2.1% | −23.0% | −11.5% | −6.6% |
| Aug | −0.4% | +0.6% | +2.1% | −0.8% | −1.7% | +4.2% |
| Sep | −0.5% | +1.2% | +0.6% | +1.8% | +5.5% | +3.3% |
| Oct | −0.8% | −5.9% | −3.2% | −15.6% | −13.9% | −6.7% |
| Nov | −0.4% | +0.5% | +0.5% | −14.2% | −4.6% | −4.7% |
| Dec | −3.6% | −3.4% | −3.6% | +0.9% | +0.2% | −0.6% |

- **April–May:** F1 now keeps up with buy and hold (+21.8% / +6.7% against +23.8% / +6.7%), where F0 made only +11.7% / +2.5%.
- **Over 2026:** F1 made +8.6%, against −3.4% for F0, +6.6% for buy and hold and +7.1% for QQQ.

## Does F1/F2 keep the drawdown advantage? Only partly

- **2024 and 2026, yes:** F1's max drawdown was 12% against 19% for buy and hold, and 20% against 32%.
- **2025, no:** 34% against 31%, because the core holds the whole list through the April 2025 drop.
- **Continuous:** F1 29% / F2 27%, against 32% for buy and hold and 23% for F0.
- **Trade-off:** F1 and F2 trade F0's low drawdown for being fully invested. They sit between F0 and buy and hold, with a better Sharpe than either over 2024–2026 (1.33–1.34, against 1.21 and 0.95).

## F3/F4 (top-5 by strength) vs F0/F1: rejected

- Excellent in 2024 (+69–72%).
- Then +8–13% in 2025 and −3% to −6% in 2026, with drawdowns of 40–53%. It held the hottest names into the July and October selloffs.
- Over 2024–2026: +85–91% at a 49–53% drawdown, worse than buy and hold on both.

## Training window (W1/W3/W5): no window is reliably better

- **Results by window:** over 2024–2026, W1 +112% / DD 16%, W3 +121% / 24%, W5 +102% / 26%, against F0 +110% / 23%.
- **Per year:** each window wins one year and loses another. W1 has the smallest drawdown but the lowest 2025 return. W5 does best in 2025, W1 best in 2026.
- **Settings stability:** the chosen settings still change almost every quarter in every window. W1 even switches between signals A and B.
- **Conclusion:** re-tuning adds nothing reliable, so keep the frozen rule.

## Verdict

- **Paper-trade F1: the frozen rule (A signals, 5 slots of 20%, swap only losers, 20% trail) with idle cash in an equal-weight core of the point-in-time durable list, rebalanced monthly.**
  - **Why F1:** it removes the cash drag that caused the 2026 loss. It beat buy and hold of the same list in 2 of 3 fresh test years (2025, 2026) and over the continuous 2024–2026 run (+179% vs +115%, Sharpe 1.33 vs 0.95), and it beat QQQ in every period (narrowly in 2026: +8.6% vs +7.1%).
  - **F2 (QQQ core) is the simpler alternative,** with slightly lower return and a slightly lower drawdown.
- **Expected range** across the three test years:
  - **Return:** about +9% to +50% a year from a fresh start.
  - **Max drawdown:** about 12–34%. Plan for 35%.
  - **What to expect in practice:** roughly buy-and-hold-like years, with the signal slots adding a few points in good years. It will not avoid a broad drawdown like April 2025.
- **Limits:**
  - Only three test years.
  - The stock map is today's list (survivorship), though the tier is point-in-time.
  - The continuous result depends on what is held at the start: 2026 ranges from +8.6% (fresh) to +34% (continuous).
  - The core ignores dividends, which is slightly conservative.
