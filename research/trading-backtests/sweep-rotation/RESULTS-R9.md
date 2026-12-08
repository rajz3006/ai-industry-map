# R9: withdrawing profits from rule F1 (2024-01-02 → 2026-12-04)

Research only. Nothing deployed, nothing under `src/` changed. Run date 2026-12-07.

**Files:** `r9.ts` (its harness is copied verbatim from `r8.ts`; run with `./run.sh r9.ts`), `r9-results.json`, `equity-R9.csv` (date, P0_total, P1_total, P1_account, P2_total, BH_total).

**The rule tested:** F1, the frozen A1 + 20% trail rule with idle money held in an equal-weight core of the point-in-time durable list, rebalanced monthly. The account starts at $100k on 2024-01-02, and P0 reproduces R8's F1 (+179.3%).

**How withdrawals work:**

- **When:** at the last close of each period, the amount above $100k is decided. It is taken out at the next open: from cash first, then the core pro rata, then the signal slots pro rata. Selling costs 5 bps.
- **The bank:** it earns 0, and the account is not refilled when it is below $100k, except in P4.
- **Slot size:** 20% of the current trading account.

**How the drawdowns are measured:**

- **Trading account %:** measured on a flow-adjusted index, so a withdrawal does not count as a loss.
- **Dollar drawdown:** the same for the account and for total wealth, because the bank only holds withdrawn money.
- **Buy and hold:** total return, rebalanced yearly to each year's list. "BH yearly" withdraws at the year-end rebalance.

| Run | Account at end | Banked | Total wealth | Total return | Max DD, trading account (% / $) | Max DD, total wealth (% / $) | 2026: June peak → Nov 20 trough (total) | Safe in the bank at the trough |
|---|---:|---:|---:|---:|---|---|---|---:|
| P0 compound (= R8 F1) | $279k | $0 | **$279k** | **+179.3%** | 29.3% / $59k | 29.3% / $59k | $323k → $264k: −$59k | $0 |
| P1 withdraw yearly | $136k | $93k | $229k | +128.6% | 27.4% / $30k | **21.0% / $30k** | $250k → $221k: −$29k | $93k |
| P2 withdraw quarterly | $91k | $118k | $209k | +109.4% | 28.4% / $31k | 22.1% / $31k | $220k → $206k: −$15k | $118k |
| P3 withdraw monthly | $90k | $113k | $203k | +103.1% | 28.2% / $30k | 21.6% / $30k | $214k → $198k: −$16k | $113k |
| P4 yearly + refill | $136k | $93k | $229k | +128.6% | 27.4% / $30k | 21.0% / $30k | same as P1 | $93k |
| BH of the list, compound | $215k | $0 | $215k | +114.6% | 32.0% / $92k | 32.0% / $92k | $287k → $195k: −$92k | $0 |
| BH of the list, yearly withdrawal | $110k | $81k | $191k | +90.8% | 32.0% / $47k | 23.4% / $47k | $228k → $181k: −$47k | $81k |

**Observations:**

1. **Withdrawing trades growth for safety.**
   - Yearly withdrawal (P1) ends at $229k, against $279k compounding: about $50k less.
   - It halves the worst dollar loss ($30k against $59k) and cuts the total-wealth drawdown from 29% to 21%.
   - In the 2026 June → November drop, P1 lost $29k with $93k already safe in the bank. P0 lost $59k with nothing banked.
2. **Withdrawing more often only costs more.** Quarterly and monthly withdrawals end at $203–209k with almost the same worst dollar loss (about $30k) as yearly.
   - Their trading accounts end below $100k ($90–91k), because good quarters are banked and weak quarters are never refilled.
   - Yearly withdrawal is the best of the withdrawal options.
3. **The refill (P4) never triggered,** because the account was above $100k at both year ends (2024 and 2025), so P4 equals P1.
   - F1 with yearly withdrawal still beats buy and hold of the list with yearly withdrawal: $229k against $191k, with a 21% vs 23% wealth drawdown.
