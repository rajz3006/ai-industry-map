# R10: F1 with a $10,000 account, fractional vs whole shares (2024-01-02 → 2026-12-04)

Research only. Nothing deployed, nothing under `src/` changed. Run date 2026-12-07.

**Files:** `r10.ts` (the R9 harness with a whole-share switch; run with `./run.sh r10.ts`), `r10-results.json` (includes every logged skip), `equity-R10.csv` (date, Q0–Q3 total wealth).

**The rule tested:** F1, the frozen A1 + 20% trail rule with idle money in an equal-weight core of the point-in-time durable list, rebalanced monthly. The account starts at $10,000. Costs are 5 bps slippage and $0 commission.

**Check:** Q0 and Q1 are exactly 1/10 of R9's P0 and P1 ($279,317.80 → $27,931.78 and $228,622.44 → $22,862.24). The dollar drawdowns match the same way.

**Whole-share rules:**

- **Signal buys:** floor(20% of the account ÷ open price) shares. If that is 0 shares, the signal is skipped and logged.
- **Core:** floor(target per stock ÷ price) shares of each list stock at each monthly rebalance. Leftover money stays in cash, and a stock priced above the per-stock target is not held.
- **Selling to fund a buy or a withdrawal:** whole shares, rounded up.

| Run | Trading account at end | Banked | Total | Total return | Max drawdown, total (% / $) | Average cash | Signals skipped for price | Core stocks not held for price | Gap vs fractional |
|---|---:|---:|---:|---:|---|---:|---:|---|---:|
| Q0 fractional, compound | $27,932 | $0 | $27,932 | +179.3% | 29.3% / $5,890 | 0.5% | 0 | – | – |
| Q1 fractional, yearly withdrawal | $13,586 | $9,276 | $22,862 | +128.6% | 21.0% / $2,972 | 0.5% | 0 | – | – |
| Q2 whole shares, compound | $27,567 | $0 | $27,567 | +175.7% | 27.3% / $4,944 | 6.8% | 0 | 26 of the list's names, at some rebalances | −$364 (−1.3%) |
| Q3 whole shares, yearly withdrawal | $14,070 | $8,586 | $22,656 | +126.6% | 20.3% / $2,787 | 8.8% | 0 | 26 names, at some rebalances | −$206 (−0.9%) |

**When core names were not held.** This is the count of monthly rebalances (out of about 35) at which each name got 0 core shares in Q2:

- MPWR 23, CDNS 25, EME 31, MSFT 26, SNPS 23, FN 23, GOOGL 23, AAPL 22, AMAT 22, TEL 22, QCOM 18, META 18, NVDA 17, TT 16, CMI 15, TER 15, LRCX 13, ANET 12, FIX 12, APH 11, AMD 7, ARM 6, AVGO 6, CSCO 5, AMKR 3, SANM 2.
- These gaps occur when the 5 signal slots are full: only a few hundred dollars are then left for a 19–21-stock core, which is less than one share of most names.

**Observations:**

1. **Whole shares cost very little at $10k.** The gap was −1.3% of end wealth compounding and −0.9% with yearly withdrawal. No signal was ever skipped, because a $2,000 slot buys at least one share of every list stock, including MPWR at about $1,000–1,400.
   - The cost is in the core: about 7–9% of the money sits in cash on average, against 0.5% with fractional shares, and many names are left out of the core at most rebalances.
   - The drawdown is slightly lower for the same reason: less invested.
2. **Fractional shares are realistic at the main US brokers**, so the fractional version is the cleaner way to run F1. Below about $5k the whole-share version would start skipping high-priced signals (MPWR, and others near $500–1,000), and the core would mostly be cash.
   - Alpaca: from $1 per order.
   - Fidelity and Robinhood: yes.
   - Schwab: only for S&P 500 stocks (Stock Slices).
