# R4: can "A1 + 20% trailing stop" be improved robustly?

Research only. Nothing deployed, nothing under `src/` changed. Run date 2026-12-07.

- Scripts: `r4-fetch.ts` (QQQ/SPY bars 2016–2026 → `data/r4-etf-long.json`; also tried Finnhub earnings history), `r4-events.ts` (type-A events 2021-01-01 → 2026-12-04 → `data/events-2021-2026.json`, same logic as `backtest.ts`; its 2026 subset matches `data/events.json` exactly, 64 of 64), `r4.ts` (harness, every idea, the random test). Run with `./run.sh <script>`.
- Outputs: `r4-results.json` (every number), `equity-R4-baseline-{all,durable}.csv`, `equity-R4-final-{all,durable}.csv` (2026).
- **Baseline reproduced:** U-all 2026 = $148,711 (+48.71%), max drawdown 24.42%, same as R2.
- Signals per year (U-all): 2021 64, 2022 90, 2023 79, 2024 70, 2025 101, 2026 64.

## Idea list and pass rule (fixed in `r4.ts` before the first run)

Main setting first, neighbours in brackets. Everything else stays as the baseline (5 slots, 20% trail from highest close, rule-1 rotation, rank by risk in ATR).

| Id | Idea | Settings |
|---|---|---|
| E1 | ATR chandelier trail: close < highest close − k·ATR(14) | k=3 [2.5, 4] |
| E2 | Trail measured from highest HIGH | 20% [15%, 25%] |
| E3 | Tighten trail after a big gain | 20%→12% once +40% [+30%, +50%; 10%, 15%] |
| E4 | Intraday hard stop at sweep low − 0.1·ATR for the first N sessions (trail stays on) | N=10 [5, 20] |
| I1 | Stock trend filter: signal close > SMA(n) | 200 [100, 150, 250] |
| I2 | Rank same-day signals by relative strength vs QQQ | 63d [42d, 126d] |
| I3 | Rank same-day signals by displacement RVOL | one setting |
| R1 | Weakest holding = lowest return relative to QQQ since entry | one setting |
| R2 | Minimum sessions held before a holding can be rotated out | 5 [3, 10, 15] |
| R3 | Rotate only if the weakest is more than X below entry | 5% [2%, 8%] |
| RE | Cooldown after a stop. The baseline **already** buys back a stopped stock on a new A signal (it only skips symbols currently held). | 10 sessions [5, 20] |
| S1 | Number of equal slots | 6 [4, 8] |
| S2 | Volatility-scaled sizing: slot × (median ATR% of the universe that day ÷ stock ATR%), capped | cap 2× [1.5×, 3×] |
| — | Earnings blackout | **Skipped.** Finnhub's free calendar returned 0–1 rows per stock for 2020–2026 (no history), so 2021–2025 can't be tested. SEC 8-K item 2.02 dates would work for US filers but not ADRs; not built. |

**Slices.** 2026 (full), H1 2026 (Jan 2–Jun 30), H2 2026 (Jul 1–Dec 4), and each year 2021–2025. Each slice is a fresh $100k run in cash. Of these, 7 slices don't overlap: H1, H2 and 2021–2025.
**Pass rule (U-all):** Sharpe wins − losses ≥ 3 out of the 7 slices, and ret/DD wins − losses ≥ 3. A win means a difference of more than 0.01. Neither H1 nor H2 may lose more than 0.1 Sharpe. U-durable needs Sharpe wins − losses ≥ 1. At least half the neighbour settings need Sharpe wins − losses ≥ 1 in U-all. If 2 or more ideas passed, one combination was allowed (only 1 passed).
**Hindsight caveat.** Both universes are today's lists: the Markets map and the Nov-2026 durable tier. Years 2021–2025 are therefore survivorship-biased in both. Sharpe is computed from daily equity, annualised, with rf = 0. Ret/DD = return ÷ max drawdown.

## Summary (main setting of each idea)

| Idea | 2026 ret (U-all) | 2026 DD | Sharpe W-L U-all (7) | ret/DD W-L U-all | Sharpe W-L U-durable | H1 & H2 ok | Neighbours ok | Result |
|---|---:|---:|---:|---:|---:|---|---|---|
| **Baseline** | **+48.7%** | **24.4%** | | | | | | |
| E1 ATR k=3 | +20.8% | 35.5% | 1-6 | 1-6 | 3-4 | no | 0/2 | fail |
| E2 20% of high | +42.9% | 27.3% | 4-2 | 4-3 | 2-1 | no | 0/2 | fail |
| E3 12% once +40% | +56.3% | 20.0% | 1-4 | 0-5 | 3-2 | yes | 0/4 | fail (only helps 2026) |
| E4 hard stop 10d | +36.1% | 31.1% | 3-4 | 3-4 | 3-3 | no | 0/2 | fail |
| I1 SMA200 | −4.0% | 44.4% | 3-4 | 3-4 | 0-5 | no | 0/3 | fail |
| I2 RS 63d | +49.8% | 30.3% | 3-4 | 3-4 | 1-2 | no | 1/2 | fail |
| I3 RVOL rank | +30.6% | 33.0% | 2-4 | 2-3 | 0-2 | no | – | fail |
| R1 weak vs QQQ | +43.3% | 33.9% | 1-6 | 1-6 | 3-1 | no | – | fail |
| R2 min hold 5 | +33.2% | 26.0% | 4-3 | 4-3 | 0-0 | no | 0/3 | fail |
| R3 rotate if < −5% | +4.2% | 21.0% | 3-4 | 4-2 | 0-2 | no | 0/2 | fail |
| RE cooldown 10 | +48.7% | 24.4% | 0-0 | 0-0 | 1-0 | yes | 0/2 | fail (no effect) |
| S1 6 slots | +26.4% | 30.0% | 3-2 | 3-4 | 4-2 | no | 0/2 | fail |
| **S2 vol sizing cap 2×** | **+66.1%** | **16.0%** | **6-1** | **5-2** | **4-3** | **yes** | **2/2** | **pass (weakly)** |

## Random-signal test (500 seeded runs per slice)

Same number of entries as the real signal list in each slice, at random (date, stock) from the same universe, run through the same rules. The figure shown is the percentile of the real result among the random runs (return / Sharpe).

| Rule set | Universe | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 |
|---|---|---:|---:|---:|---:|---:|---:|
| Baseline | U-all | 96 / 96 | 54 / 40 | 93 / 81 | 53 / 39 | 49 / 44 | **96 / 97** |
| Baseline | U-durable | 89 / 96 | 89 / 85 | 42 / 23 | 80 / 89 | 97 / 92 | **92 / 93** |
| S2 vol sizing | U-all | 89 / 96 | 71 / 61 | 91 / 85 | 53 / 36 | 23 / 24 | **99 / 99** |
| S2 vol sizing | U-durable | 80 / 91 | 92 / 92 | 38 / 35 | 76 / 84 | 94 / 94 | **80 / 81** |

Median random return in 2026 (U-all) was +2.8% for the baseline and +5.1% with S2; the 10th–90th percentile band was −20% to +32%. In 2022, 2024 and 2025 the real U-all signals did no better than random entries (about the 40th–55th percentile). The real signals helped in 2021, 2023 and 2026. 2026 is a top-5% outcome, which makes it partly luck, and it should not be used as the expectation.

## Recommendation

- **Nothing here is a strong, robust improvement.** 12 of the 13 ideas failed. Several looked better on 2026 alone but failed out of sample: E3 tighten +56%, I2 RS ranking +50%. E3 is the classic case, winning 2026 and losing 4–5 of the 7 other slices. These should not be adopted.
- **The only candidate is S2, volatility-scaled sizing (cap 2×; the 1.5× and 3× caps give nearly the same result).** In U-all it beat the baseline on Sharpe in 6 of 7 out-of-sample slices and on ret/DD in 5 of 7, helped in both halves of 2026, and cut drawdown in every down slice (2022 −22% → −14%, H2 2026 −21% → −14%). Average cash stayed the same (10.5% vs 10.8%), so the gain is not just from holding more cash.
  - **The weak points:** it gave up return in strong years (2023 +83% → +64%, 2025 +32% → +14%). On the 20 durable earners it was nearly neutral (Sharpe 4-3) and clearly worse in 2026 (+30% → +17%).
  - **In plain terms:** S2 lowers risk. It does not raise return.
- **If adopted**, expect outcomes per year in roughly the range seen out of sample: −15% to +65% return, Sharpe about −0.5 to 2.3, max drawdown about 10–30% (U-all years: 11–28%, against 9–35% for the baseline). 2026's +66% / 16% DD is the lucky top of that range.
- **What would make it fail:**
  - A strong momentum year led by high-volatility names. S2 under-weights exactly those names, as in 2023 and 2025.
  - A universe of similar-volatility stocks, where S2 changes nothing (the durable list).
  - Regime changes in which the ATR at entry doesn't predict later moves.
- **The bigger finding:** in 3 of the 5 earlier years, the A-signal rotation did no better than random entries into the same stocks. Most of the out-of-sample return is the universe's own (survivorship-biased) beta, not the signal.

## Full tables (every setting, both universes)

Cells H1..2025 = return % / Sharpe. W-L = wins-losses against the baseline over the 7 slices H1, H2, 2021–2025.

### E1: ATR chandelier trail (max close − k·ATR14) — FAIL (Sharpe, ret/DD, H1/H2, durable, neighbours)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **k=3** | 20.8% | 35.5% | 0.59 | 0.68 | 57 / 1.96 | -36 / -3.38 | 34 / 1.65 | -29 / -1.19 | 21 / 0.90 | 18 / 0.71 | 69 / 1.37 | 1-6 | 1-6 | fail |
| k=2.5 | -3.8% | 36.5% | -0.10 | 0.09 | 32 / 1.42 | -35 / -3.55 | 22 / 1.12 | -24 / -1.11 | 29 / 1.01 | 23 / 0.88 | 28 / 0.83 | 0-7 | 0-7 |  |
| k=4 | 47.3% | 24.2% | 1.95 | 1.15 | 75 / 2.33 | -27 / -2.27 | 25 / 1.19 | -22 / -0.70 | 70 / 1.68 | 44 / 1.48 | 64 / 1.30 | 3-4 | 2-5 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **k=3** | -1.6% | 12.9% | -0.12 | -0.02 | -4 / -0.62 | -4 / -0.30 | 19 / 1.25 | -4 / -0.12 | 33 / 1.69 | -0 / -0.04 | 47 / 1.83 | 3-4 | 3-4 |  |
| k=2.5 | -3.5% | 12.6% | -0.28 | -0.20 | -6 / -2.02 | -4 / -0.44 | 4 / 0.48 | -4 / -0.12 | 24 / 1.47 | 2 / 0.34 | 37 / 1.76 | 1-6 | 1-6 |  |
| k=4 | 30.8% | 17.4% | 1.77 | 1.16 | 33 / 1.97 | -1 / -0.00 | 24 / 1.37 | 4 / 0.27 | 32 / 1.59 | 3 / 0.45 | 67 / 2.06 | 5-2 | 5-2 |  |

### E2: Trail from highest HIGH — FAIL (Sharpe, ret/DD, H1/H2, neighbours)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **20% of high** | 42.9% | 27.3% | 1.57 | 1.19 | 82 / 2.80 | -30 / -2.76 | 49 / 1.92 | -18 / -0.59 | 75 / 2.30 | 33 / 1.17 | 34 / 0.99 | 4-2 | 4-3 | fail |
| 15% of high | 46.5% | 22.7% | 2.05 | 1.33 | 71 / 2.73 | -28 / -2.81 | 34 / 1.44 | -13 / -0.41 | 46 / 1.84 | 29 / 1.15 | 6 / 0.34 | 2-5 | 1-6 |  |
| 25% of high | 22.8% | 20.4% | 1.12 | 0.77 | 41 / 1.82 | -24 / -1.97 | 50 / 2.16 | -34 / -1.15 | 85 / 2.13 | 33 / 1.10 | 38 / 1.01 | 2-4 | 2-4 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **20% of high** | 31.5% | 19.7% | 1.60 | 1.22 | 32 / 1.95 | -3 / -0.24 | 48 / 2.22 | -7 / -0.17 | 36 / 1.41 | 21 / 1.45 | 64 / 1.96 | 2-1 | 2-1 |  |
| 15% of high | -1.6% | 12.2% | -0.13 | -0.03 | -4 / -0.81 | -2 / -0.16 | 46 / 2.24 | -0 / 0.11 | 31 / 1.35 | 16 / 1.35 | 81 / 2.28 | 4-3 | 3-4 |  |
| 25% of high | 26.3% | 23.4% | 1.13 | 1.03 | 32 / 1.96 | -6 / -0.46 | 48 / 2.22 | -3 / 0.08 | 36 / 1.39 | 21 / 1.45 | 64 / 1.87 | 1-2 | 2-3 |  |

### E3: Tighten trail after a big gain — FAIL (Sharpe, ret/DD, neighbours)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **12% once +40%** | 56.3% | 20.0% | 2.81 | 1.49 | 68 / 2.59 | -21 / -1.80 | 42 / 1.90 | -22 / -0.76 | 71 / 2.21 | 30 / 1.09 | 21 / 0.74 | 1-4 | 0-5 | fail |
| 12% once +30% | 51.3% | 20.0% | 2.57 | 1.38 | 62 / 2.40 | -21 / -1.80 | 45 / 2.06 | -19 / -0.63 | 54 / 1.86 | 37 / 1.27 | 45 / 1.25 | 3-3 | 3-3 |  |
| 12% once +50% | 51.5% | 20.0% | 2.57 | 1.40 | 68 / 2.59 | -21 / -1.80 | 49 / 2.13 | -22 / -0.76 | 72 / 2.11 | 36 / 1.23 | 19 / 0.66 | 2-3 | 1-4 |  |
| 10% once +40% | 54.8% | 19.6% | 2.80 | 1.47 | 68 / 2.58 | -21 / -1.80 | 42 / 1.95 | -22 / -0.76 | 64 / 2.08 | 31 / 1.14 | 51 / 1.36 | 1-3 | 1-4 |  |
| 15% once +40% | 55.5% | 21.3% | 2.60 | 1.44 | 72 / 2.60 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 45 / 1.50 | 36 / 1.28 | 32 / 0.92 | 2-2 | 1-2 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **12% once +40%** | 16.4% | 16.2% | 1.01 | 0.87 | 14 / 1.39 | -4 / -0.32 | 46 / 2.24 | -5 / -0.10 | 38 / 1.47 | 21 / 1.45 | 85 / 2.41 | 3-2 | 2-3 |  |
| 12% once +30% | 6.3% | 13.0% | 0.49 | 0.44 | 5 / 0.62 | -4 / -0.32 | 46 / 2.24 | -5 / -0.10 | 37 / 1.52 | 21 / 1.45 | 80 / 2.36 | 4-1 | 3-2 |  |
| 12% once +50% | 13.0% | 16.2% | 0.80 | 0.72 | 14 / 1.39 | -4 / -0.32 | 46 / 2.24 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 85 / 2.41 | 2-1 | 1-2 |  |
| 10% once +40% | 15.7% | 15.8% | 0.99 | 0.85 | 14 / 1.39 | -4 / -0.32 | 51 / 2.40 | -5 / -0.10 | 39 / 1.53 | 21 / 1.45 | 62 / 2.14 | 4-1 | 4-1 |  |
| 15% once +40% | 13.5% | 16.2% | 0.83 | 0.75 | 14 / 1.39 | -4 / -0.32 | 46 / 2.24 | -6 / -0.12 | 41 / 1.57 | 21 / 1.45 | 57 / 1.82 | 3-2 | 2-3 |  |

### E4: Hard stop below sweep extreme for first N sessions — FAIL (Sharpe, ret/DD, H1/H2, durable, neighbours)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **N=10** | 36.1% | 31.1% | 1.16 | 1.04 | 76 / 2.66 | -30 / -3.16 | 47 / 2.08 | -28 / -1.26 | 75 / 1.97 | 38 / 1.20 | 39 / 1.05 | 3-4 | 3-4 | fail |
| N=5 | 46.0% | 25.5% | 1.81 | 1.24 | 76 / 2.66 | -24 / -2.25 | 48 / 2.09 | -27 / -1.13 | 75 / 1.97 | 38 / 1.20 | 39 / 1.05 | 3-4 | 3-4 |  |
| N=20 | 35.1% | 31.1% | 1.13 | 1.03 | 76 / 2.64 | -29 / -3.04 | 47 / 2.08 | -28 / -1.26 | 75 / 1.95 | 38 / 1.20 | 44 / 1.16 | 3-4 | 3-4 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **N=10** | 29.1% | 19.5% | 1.50 | 1.18 | 34 / 2.07 | -5 / -0.71 | 45 / 1.94 | -3 / -0.05 | 40 / 1.55 | 10 / 0.98 | 62 / 1.87 | 3-3 | 3-3 |  |
| N=5 | 26.9% | 20.8% | 1.29 | 1.11 | 32 / 1.95 | -5 / -0.71 | 48 / 2.22 | -4 / -0.07 | 40 / 1.55 | 14 / 1.13 | 62 / 1.87 | 2-2 | 2-2 |  |
| N=20 | 30.6% | 14.2% | 2.15 | 1.35 | 29 / 2.03 | -3 / -0.45 | 39 / 1.77 | -6 / -0.18 | 40 / 1.55 | 6 / 0.70 | 64 / 1.93 | 3-3 | 3-3 |  |

### I1: Stock trend filter: signal close > SMA(n) — FAIL (Sharpe, ret/DD, H1/H2, durable, neighbours)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **SMA200** | -4.0% | 44.4% | -0.09 | 0.11 | 51 / 1.94 | -28 / -2.30 | 45 / 1.98 | -27 / -1.38 | 82 / 2.16 | 40 / 1.34 | 127 / 2.24 | 3-4 | 3-4 | fail |
| SMA100 | 27.5% | 37.7% | 0.73 | 0.84 | 77 / 2.56 | -20 / -1.98 | 53 / 2.12 | -25 / -1.23 | 81 / 2.10 | 24 / 0.87 | 23 / 0.98 | 2-5 | 4-3 |  |
| SMA150 | -2.4% | 42.1% | -0.06 | 0.14 | 51 / 1.96 | -27 / -2.69 | 51 / 2.16 | -22 / -1.05 | 82 / 2.16 | 56 / 1.66 | 30 / 1.20 | 3-3 | 4-3 |  |
| SMA250 | 27.3% | 42.0% | 0.65 | 0.82 | 86 / 2.75 | -25 / -2.06 | 45 / 1.98 | -29 / -1.49 | 77 / 2.06 | 42 / 1.25 | 84 / 1.74 | 3-4 | 4-3 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **SMA200** | -5.1% | 18.0% | -0.28 | -0.31 | 2 / 0.48 | -7 / -0.80 | 48 / 2.22 | -12 / -0.62 | 30 / 1.43 | 21 / 1.45 | 39 / 1.67 | 0-5 | 0-5 |  |
| SMA100 | -6.7% | 18.0% | -0.37 | -0.56 | -2 / -0.33 | -5 / -0.77 | 50 / 2.30 | -12 / -0.75 | 31 / 1.41 | 21 / 1.65 | 23 / 1.39 | 2-5 | 2-5 |  |
| SMA150 | -9.5% | 18.3% | -0.52 | -1.06 | -2 / -0.33 | -8 / -2.02 | 50 / 2.30 | -11 / -0.50 | 30 / 1.43 | 21 / 1.45 | 13 / 0.97 | 1-5 | 1-5 |  |
| SMA250 | -4.0% | 17.9% | -0.22 | -0.19 | 6 / 0.93 | -7 / -0.80 | 48 / 2.22 | -16 / -0.80 | 31 / 1.47 | 21 / 1.45 | 39 / 1.67 | 0-5 | 0-5 |  |

### I2: Rank same-day signals by RS vs QQQ — FAIL (Sharpe, ret/DD, H1/H2, durable)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **63d** | 49.8% | 30.3% | 1.64 | 1.24 | 92 / 2.87 | -29 / -2.10 | 38 / 1.67 | -33 / -1.20 | 37 / 1.28 | 40 / 1.25 | 34 / 0.94 | 3-4 | 3-4 | fail |
| 42d | 49.7% | 30.5% | 1.63 | 1.23 | 89 / 2.81 | -30 / -2.20 | 38 / 1.68 | -26 / -0.93 | 36 / 1.37 | 39 / 1.22 | 34 / 0.94 | 3-4 | 3-4 |  |
| 126d | 45.7% | 31.7% | 1.44 | 1.17 | 89 / 2.81 | -30 / -2.17 | 50 / 2.02 | -21 / -0.65 | 80 / 2.08 | 38 / 1.20 | 34 / 0.94 | 4-2 | 4-3 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **63d** | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -9 / -0.28 | 33 / 1.34 | 21 / 1.45 | 60 / 1.93 | 1-2 | 0-3 |  |
| 42d | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -8 / -0.19 | 33 / 1.34 | 21 / 1.45 | 79 / 2.28 | 1-2 | 1-2 |  |
| 126d | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -6 / -0.13 | 33 / 1.34 | 21 / 1.45 | 49 / 1.70 | 1-2 | 1-2 |  |

### I3: Rank same-day signals by displacement RVOL — FAIL (Sharpe, ret/DD, H1/H2, durable)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **rvol** | 30.6% | 33.0% | 0.93 | 0.90 | 75 / 2.60 | -31 / -2.27 | 50 / 2.16 | -25 / -0.77 | 83 / 2.06 | 38 / 1.23 | 34 / 0.94 | 2-4 | 2-3 | fail |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **rvol** | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -8 / -0.18 | 33 / 1.34 | 21 / 1.45 | 44 / 1.50 | 0-2 | 0-2 |  |

### R1: Weakest = lowest return relative to QQQ since entry — FAIL (Sharpe, ret/DD, H1/H2)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **rel QQQ** | 43.3% | 33.9% | 1.28 | 1.14 | 74 / 2.51 | -23 / -2.06 | 36 / 1.60 | -25 / -0.88 | 72 / 1.71 | 57 / 1.66 | 3 / 0.27 | 1-6 | 1-6 | fail |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **rel QQQ** | 28.5% | 20.0% | 1.43 | 1.15 | 32 / 1.95 | -4 / -0.32 | 51 / 2.01 | -2 / 0.05 | 41 / 1.59 | 21 / 1.45 | 69 / 1.94 | 3-1 | 1-3 |  |

### R2: Minimum holding sessions before rotation — FAIL (Sharpe, ret/DD, H1/H2, durable, neighbours)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **5** | 33.2% | 26.0% | 1.28 | 0.97 | 49 / 1.89 | -19 / -1.56 | 39 / 1.63 | -33 / -1.36 | 85 / 2.18 | 37 / 1.35 | 40 / 1.02 | 4-3 | 4-3 | fail |
| 3 | 28.6% | 26.1% | 1.10 | 0.88 | 45 / 1.79 | -19 / -1.55 | 48 / 2.05 | -30 / -1.14 | 80 / 2.01 | 46 / 1.53 | 55 / 1.27 | 3-4 | 3-4 |  |
| 10 | 10.4% | 22.1% | 0.47 | 0.49 | 15 / 0.92 | -21 / -1.75 | 29 / 1.22 | -25 / -0.91 | 41 / 1.33 | 48 / 1.45 | 55 / 1.28 | 3-4 | 3-4 |  |
| 15 | 9.9% | 21.9% | 0.45 | 0.48 | 14 / 0.89 | -21 / -1.89 | 43 / 1.64 | -34 / -1.43 | 36 / 1.37 | 48 / 1.45 | 28 / 0.83 | 1-6 | 1-6 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **5** | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | 0-0 | 0-0 |  |
| 3 | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | 0-0 | 0-0 |  |
| 10 | 28.5% | 20.0% | 1.43 | 1.15 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -6 / -0.10 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | 1-0 | 0-0 |  |
| 15 | 28.5% | 20.0% | 1.43 | 1.15 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -6 / -0.10 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | 1-0 | 0-0 |  |

### R3: Rotate only if weakest below entry by > X — FAIL (Sharpe, ret/DD, H1/H2, durable, neighbours)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **X=5%** | 4.2% | 21.0% | 0.20 | 0.30 | 11 / 0.80 | -21 / -1.82 | 48 / 2.01 | -24 / -0.87 | 85 / 2.34 | 67 / 1.86 | 33 / 0.95 | 3-4 | 4-2 | fail |
| X=2% | 37.2% | 25.1% | 1.48 | 1.07 | 54 / 2.10 | -21 / -1.81 | 42 / 1.74 | -29 / -1.10 | 82 / 2.27 | 57 / 2.06 | 27 / 0.82 | 2-5 | 2-4 |  |
| X=8% | 8.1% | 20.5% | 0.40 | 0.43 | 15 / 1.00 | -21 / -1.82 | 32 / 1.52 | -22 / -0.80 | 31 / 1.47 | 64 / 1.88 | 36 / 1.02 | 2-5 | 2-4 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **X=5%** | 28.5% | 20.0% | 1.43 | 1.15 | 32 / 1.95 | -4 / -0.32 | 41 / 2.14 | -7 / -0.17 | 36 / 1.44 | 21 / 1.45 | 62 / 1.87 | 0-2 | 0-2 |  |
| X=2% | 28.5% | 20.0% | 1.43 | 1.15 | 32 / 1.95 | -4 / -0.32 | 41 / 2.14 | -7 / -0.17 | 36 / 1.44 | 21 / 1.45 | 62 / 1.87 | 0-2 | 0-2 |  |
| X=8% | 28.5% | 20.0% | 1.43 | 1.15 | 32 / 1.95 | -4 / -0.32 | 54 / 2.37 | -7 / -0.20 | 36 / 1.44 | 21 / 1.45 | 62 / 1.87 | 1-2 | 1-2 |  |

### RE: Cooldown after a stop (baseline already allows buy-back) — FAIL (Sharpe, ret/DD, neighbours)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **10** | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | 0-0 | 0-0 | fail |
| 5 | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | 0-0 | 0-0 |  |
| 20 | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | 0-0 | 0-0 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **10** | 23.9% | 26.6% | 0.90 | 0.98 | 32 / 1.97 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | 1-0 | 1-0 |  |
| 5 | 23.9% | 26.6% | 0.90 | 0.98 | 32 / 1.97 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | 1-0 | 1-0 |  |
| 20 | 23.9% | 26.6% | 0.90 | 0.98 | 32 / 1.97 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | 1-0 | 1-0 |  |

### S1: Number of slots — FAIL (Sharpe, ret/DD, H1/H2, neighbours)


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **6** | 26.4% | 30.0% | 0.88 | 0.85 | 60 / 2.25 | -26 / -2.17 | 47 / 2.15 | -15 / -0.47 | 74 / 2.11 | 35 / 1.17 | 45 / 1.21 | 3-2 | 3-4 | fail |
| 4 | 57.5% | 21.1% | 2.73 | 1.41 | 67 / 2.29 | -13 / -1.07 | 53 / 2.16 | -32 / -1.18 | 40 / 1.29 | 45 / 1.38 | 24 / 0.71 | 2-4 | 2-5 |  |
| 8 | 8.5% | 37.7% | 0.23 | 0.42 | 47 / 1.93 | -25 / -2.52 | 44 / 1.96 | -23 / -0.87 | 56 / 1.87 | 31 / 1.27 | 48 / 1.34 | 2-5 | 2-5 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **6** | 24.4% | 18.8% | 1.30 | 1.10 | 27 / 1.93 | -4 / -0.33 | 54 / 2.34 | -5 / -0.11 | 35 / 1.53 | 18 / 1.45 | 72 / 2.08 | 4-2 | 4-2 |  |
| 4 | 37.9% | 21.4% | 1.77 | 1.26 | 39 / 1.98 | -3 / -0.15 | 47 / 2.26 | -9 / -0.25 | 36 / 1.40 | 23 / 1.50 | 69 / 1.95 | 5-2 | 5-2 |  |
| 8 | 18.4% | 15.8% | 1.17 | 1.05 | 20 / 1.90 | -3 / -0.36 | 42 / 2.14 | -8 / -0.24 | 29 / 1.44 | 14 / 1.43 | 73 / 2.17 | 1-6 | 2-5 |  |

### S2: Volatility-scaled sizing (median ATR%/ATR%, capped) — PASS


U-all (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 48.7% | 24.4% | 2.00 | 1.28 | 75 / 2.62 | -21 / -1.80 | 50 / 2.16 | -22 / -0.76 | 83 / 2.08 | 37 / 1.17 | 32 / 0.90 | | | |
| **cap 2x** | 66.1% | 16.0% | 4.13 | 1.64 | 77 / 2.71 | -14 / -1.67 | 46 / 2.30 | -14 / -0.48 | 64 / 2.13 | 37 / 1.27 | 14 / 0.60 | 6-1 | 5-2 | PASS |
| cap 1.5x | 63.8% | 18.2% | 3.50 | 1.60 | 79 / 2.76 | -17 / -1.87 | 48 / 2.30 | -15 / -0.52 | 73 / 2.17 | 37 / 1.25 | 22 / 0.80 | 5-2 | 5-2 |  |
| cap 3x | 66.1% | 16.0% | 4.13 | 1.64 | 77 / 2.71 | -11 / -1.36 | 46 / 2.30 | -13 / -0.45 | 62 / 2.17 | 37 / 1.28 | 13 / 0.58 | 6-1 | 5-2 |  |

U-durable (cells H1..2025 = return % / Sharpe)

| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 30.4% | 20.3% | 1.50 | 1.19 | 32 / 1.95 | -4 / -0.32 | 48 / 2.22 | -7 / -0.17 | 39 / 1.50 | 21 / 1.45 | 62 / 1.87 | | | |
| **cap 2x** | 16.8% | 18.9% | 0.89 | 0.82 | 20 / 1.55 | -4 / -0.29 | 41 / 2.13 | -3 / -0.00 | 34 / 1.62 | 21 / 1.48 | 48 / 1.81 | 4-3 | 3-3 |  |
| cap 1.5x | 16.8% | 18.9% | 0.89 | 0.82 | 20 / 1.55 | -4 / -0.29 | 41 / 2.13 | -3 / -0.00 | 34 / 1.59 | 21 / 1.48 | 48 / 1.80 | 4-3 | 3-3 |  |
| cap 3x | 16.8% | 18.9% | 0.89 | 0.82 | 20 / 1.55 | -4 / -0.29 | 41 / 2.13 | -3 / -0.00 | 33 / 1.62 | 21 / 1.48 | 48 / 1.81 | 4-3 | 3-3 |  |
