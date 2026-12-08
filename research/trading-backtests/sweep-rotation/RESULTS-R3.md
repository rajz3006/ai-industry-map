# R3: Sweep Setups on the 20 "Durable earner" stocks (2026)

Research only. Run date: 2026-12-07.

- **Script and outputs:** `r3.ts` (run with `./run.sh r3.ts`) writes `r3-results.json` (every run, with each sale and its reason and P&L by symbol) and `equity-R3-<run>.csv`.
- **Rules:** the same as R1/R2. Long only, $100k, 5 slots of 20% of equity, next-open fills, 5 bps per side, Jan 2 – Dec 4 2026. A1 is displacement signals with "swap only losers". B2 is full signals with "always swap". The trailing stop sells at the next open after a close more than X% below the highest close since entry.
- **Universe:** the 20 stocks with tier "Durable earner" in `reports/earners-vs-borrowers-v2-2026-11-19.json`: AAPL AMAT AMD ANET ARM AVGO CDNS CMI CSCO EME LRCX META MPWR MSFT NVDA PWR QCOM TEL TER TT.
- **Signals:** they come from the R1 list, which was computed one symbol at a time, filtered to these 20. The result is identical to rerunning the engine on the 20.

**Signals in 2026: 12 of type A and 5 of type B.**

- Only 9 of the 20 stocks produced any signal: CDNS, ARM, TER, MSFT, TEL, CMI, TT, QCOM and MPWR.
- None came from AMD, PWR, ANET, CSCO or AAPL, the best performers of the year.
- With so few signals, slots sit empty, which the "Invested" column shows.

## Comparison

| Run | End value | Return | Max drawdown | High (date) | Buys / sells | Trailing exits | Invested (avg) | End holdings (return) |
|---|---:|---:|---:|---|---:|---:|---:|---|
| A1, no exit | $103,117 | +3.12% | 37.3% | $160,757 (Jun 18) | 6 / 1 | – | 76% | CDNS −7.0%, ARM +34.1%, MSFT −3.2%, TEL +9.3%, QCOM +7.9% |
| A1 + trail 15% | $111,633 | +11.63% | 15.0% | $123,705 (Apr 24) | 11 / 9 | 8 | 37% | TEL +9.3%, TT 0.0%; 58% cash |
| **A1 + trail 20%** | $130,449 | **+30.45%** | 20.3% | $155,192 (Jun 1) | 11 / 7 | 6 | 53% | MSFT +19.2%, TEL +9.3%, TT 0.0%, QCOM +7.9%; 20% cash |
| A1 + trail 25% | $126,309 | +26.31% | 23.4% | $155,192 (Jun 1) | 10 / 5 | 4 | 57% | MSFT −3.2%, TEL +9.3%, TT 0.0%, QCOM +7.9%, MPWR −1.9% |
| B2, no exit | $108,544 | +8.54% | 30.4% | $151,847 (Jun 18) | 5 / 0 | – | 64% | CDNS −10.3%, ARM +26.5%, MSFT +17.0%, TEL +5.5%, MPWR −6.6% |
| B2 + trail 15% | $111,149 | +11.15% | 9.2% | $119,061 (Nov 4) | 5 / 4 | 4 | 26% | TEL +5.5%; 80% cash |
| **B2 + trail 20%** | $132,687 | **+32.69%** | 13.3% | $148,852 (Jun 3) | 5 / 3 | 3 | 39% | MSFT +17.0%, TEL +5.5%; 56% cash |
| B2 + trail 25% | $131,728 | +31.73% | 13.9% | $148,852 (Jun 3) | 5 / 2 | 2 | 42% | MSFT +17.0%, TEL +5.5%, MPWR −6.6%; 36% cash |
| Equal weight, the 20 (total return) | $116,835 | +16.83% | 32.2% | $157,614 (Jun 22) | | | 100% | |
| QQQ (total return) | $107,098 | +7.10% | 19.9% | $124,322 (Oct 6) | | | 100% | |
| SPY (total return) | $107,412 | +7.41% | 11.5% | $114,937 (Oct 6) | | | 100% | |
| *R2, full list: A1 + trail 20%* | $148,711 | +48.71% | 24.4% | $191,969 (Jun 4) | 42 / 37 | 12 | | |
| *R2, full list: B2 + trail 20%* | $121,296 | +21.30% | 22.6% | $150,824 (Jun 1) | 23 / 19 | 13 | | |

The main runs are in bold.

**Biggest contributors (P&L):**

- **A1 + trail 20%:** ARM +$31.6k (bought Feb 9, trailing exit Jun 10 at +161%), TEL +$2.4k, TER +$2.1k, CMI −$5.4k, MPWR −$1.1k. The run made +$30.4k in total.
- **B2 + trail 20%:** ARM +$28.8k (Feb 11 → Jun 10, +146%), MSFT +$4.5k, TEL +$1.4k, MPWR −$2.4k. The run made +$32.7k in total.
- **2026 total return of the 20 stocks:**
  - Best: AMD +102%, PWR +49%, ANET +47%, CSCO +46%, MPWR +44%, ARM +41%.
  - Worst: NVDA −26%, CMI −14%, AVGO −8%.

## Observations

1. **ARM is the whole result.** Without it, both 20% runs are roughly flat to slightly negative.
   - The trailing stop sold ARM on Jun 10 near its peak, at +146% to +161%. Holding it to Dec 4 kept only +27% to +34%. That one exit is the difference between the no-exit runs (+3% and +9%) and the 20% runs (+30% and +33%).
2. **There are too few signals for 5 slots.** 12 A and 5 B signals in 11 months meant the trailing-stop runs held only 39–57% invested on average, and B2 + 20% ended 56% in cash.
   - Low exposure is also why drawdowns are small (13–20%, against 32% for the equal-weight 20).
   - The signals also missed the year's best stocks (AMD, PWR, ANET, CSCO): none of them produced a signal.
3. **Compared with the full list (R2):**
   - B2 + 20% does better on the 20: +32.7% with a 13% drawdown, against +21.3% with a 23% drawdown.
   - A1 + 20% does worse: +30.5% against +48.7%. The full list's A1 caught MRVL and HPE as well as ARM.
   - Both 20% and 25% runs beat the equal-weight 20 (+16.8%), QQQ and SPY.
   - As in R2, the 15% setting is clearly worse (+11%), so the result depends on the exact stop setting.
4. **Limits:**
   - It is one year, and 5–12 trades decide it.
   - The tier list is built from data up to Nov 2026, so choosing these 20 uses hindsight.
   - The 20% stop was picked after seeing the 2026 chart (R2).
   - The universe is today's map, so survivorship bias applies.
   - Treat the numbers as a rough look, not as evidence.
