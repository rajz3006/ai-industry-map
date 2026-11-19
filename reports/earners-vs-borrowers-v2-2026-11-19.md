# Earners vs Borrowers v2 — the 94 US-listed map symbols

Generated 2026-11-19 by `scripts/earners-vs-borrowers.mjs`. Source: SEC EDGAR company facts (TTM to each company's latest filed quarter) and Yahoo Finance daily closes. Not investment advice.

**Provenance.** **V** = read from a filing. **I** = inferred by the script (flagged where used). Tier labels, peak flag, grade and sub-sector are I. Raw cash-flow, debt, lease and interest numbers are V.

## Rules

- **FCF** = operating cash flow − capex (TTM). **Margin** = FCF / revenue. **Net debt** = total debt − cash and short-term investments.
- **Original groups** (kept so the two versions can be compared): Earner-fortress (margin ≥ 15% and net cash or net debt/OCF < 1), Earner (margin ≥ 5%), Stretched (FCF > 0, margin < 5%), Borrower debt-funded (FCF < 0, OCF > 0, profitable), Borrower pre-profit (FCF < 0 and OCF ≤ 0 or net loss).
- **Added tests** (a name passes or fails each one it has data for): F1 FCF positive in every one of the last 3–5 fiscal years · F2 worst fiscal-year FCF margin ≥ 5% · F3 interest coverage (operating income / interest) ≥ 8x, or no meaningful interest · F4 net debt ≤ 1.5x OCF, or net cash · F5 next-12-month debt maturities ≤ cash.
- **Grade:** A = all tests pass, B = one fails, C = two or more fail, ? = fewer than 4 tests have data.
- **Peak flag (I):** TTM margin > 10% and > 1.5x the median fiscal-year margin. **Short history:** fewer than 3 fiscal years of data.
- **v2 tier:** Stretched / Borrower tiers stay as before. Among FCF-positive names: *leveraged* if F3 or F4 fails; else *short history*; else *peak-cycle risk*; else *durable* if grade A/B; else *mixed record*.
- **Special** (banks, asset managers, REITs, regulated utilities) and non-USD / non-us-gaap filers are not screened.

## 1. Counts by v2 tier

| Tier | n | OCF | Capex | FCF | Net debt (known) |
|---|---|---|---|---|---|
| Durable earner | 20 | $731B | $273B | $457B | -$17B |
| Earner, peak-cycle risk | 10 | $144B | $36B | $109B | -$64B |
| Earner, leveraged | 16 | $99B | $32B | $66B | $147B |
| Stretched (capex eats the cash) | 7 | $189B | $166B | $23B | -$120B |
| Borrower, debt-funded | 5 | $217B | $297B | -$80B | $159B |
| Borrower, pre-profit | 13 | $3B | $51B | -$49B | $30B |
| Special (FCF screen does not apply) | 13 | — | — | — | — |
| Not screened | 10 | — | — | — | — |

## 2. Who moved: original group → v2 tier

| Original group | → v2 tier | Symbols |
|---|---|---|
| Earner-fortress | Durable earner | MSFT AAPL NVDA AVGO AMD ARM QCOM CDNS CSCO AMAT LRCX ANET MPWR TER TEL TT |
| Earner-fortress | Earner, peak-cycle risk | MU CRDO ALAB VRT GEV WDC SNDK STX FIX |
| Earner-fortress | Earner, leveraged | MRVL KLAC |
| Earner | Durable earner | META CMI EME PWR |
| Earner | Earner, peak-cycle risk | BE |
| Earner | Earner, leveraged | BABA INTC SNPS DELL HPE VST TLN APH ENTG GLW ETN JCI CAT GNRC |
| Stretched | Stretched (capex eats the cash) | GOOGL CEG TTMI CLS JBL MOD SANM |
| Borrower, debt-funded | Borrower, debt-funded | AMZN ORCL NBIS AMKR FN |
| Borrower, pre-profit | Borrower, pre-profit | CRWV BIDU SMCI APLD IREN CIFR COHR CORZ VNET GLXY WULF HUT AAOI |
| Special | Special (FCF screen does not apply) | EQIX DLR ETR NEE D AEP APO BX GS OWL BLK KKR IRM |
| Not screened | Not screened | SPCX TCEHY CBRS TSM ASML ASX OKLO CCJ BN GDS |

## 3. Durable earners (V numbers; tier is I) — sorted by FCF margin

| Symbol | Sub-sector | Rev | FCF | Margin | 5-yr min / median | Coverage | Net debt / OCF | Leases | Pays out vs FCF | Grade |
|---|---|---|---|---|---|---|---|---|---|---|
| AVGO | Chip designers | $89.1B | $39.4B | 44% | 38% / 49% | 13.7x | 0.9x | $1.4B | $20.5B / $39.4B | A |
| ANET | Servers & networking | $11.9B | $5.0B | 42% | 10% / 34% | 7883.7x | net cash | $0.1B | $0.6B / $5.0B | A |
| NVDA | Chip designers | $303.0B | $127.0B | 42% | 14% / 44% | 425.8x | net cash | $5.5B | $62.1B / $127.0B | A |
| CDNS | EDA software | $6.1B | $1.8B | 29% | 24% / 30% | 14.0x | 0.4x | $0.2B | $1.0B / $1.8B | A |
| AAPL | Mega-cap platforms | $478.8B | $136.1B | 28% | 24% / 28% | 40.2x | 0.1x | $14.4B | $102.1B / $136.1B | A |
| LRCX | Semi equipment | $26.1B | $6.5B | 25% | 15% / 27% | 63.9x | net cash | $0.4B | $5.2B / $6.5B | A |
| CSCO | Servers & networking | $67.0B | $13.7B | 21% | 19% / 23% | 11.8x | 0.4x | $1.7B | $12.7B / $13.7B | A |
| TER | Semi equipment | $5.0B | $1.0B | 20% | 13% / 16% | 147.1x | net cash | $0.1B | $0.4B / $1.0B | A |
| QCOM | Chip designers | $43.1B | $8.7B | 20% | 15% / 27% | 12.6x | 0.6x | $0.9B | $10.0B / $8.7B | A |
| ARM | Chip designers | $4.9B | $1.0B | 20% | 4% / 20% | no debt cost | net cash | $0.5B | $0.0B / $1.0B | B |
| AMAT | Semi equipment | $30.8B | $5.6B | 18% | 18% / 21% | 33.0x | net cash | $0.4B | $3.5B / $5.6B | A |
| MSFT | Mega-cap platforms | $346.4B | $60.0B | 17% | 20% / 28% | 50.6x | net cash | $98.5B | $48.0B / $60.0B | A |
| TEL | Components & connectivity | $19.9B | $3.4B | 17% | 10% / 17% | 32.2x | 0.9x | $0.6B | $2.8B / $3.4B | A |
| TT | Electrical / thermal / building | $23.2B | $3.8B | 16% | 8% / 12% | 19.2x | 0.6x | $0.8B | $2.5B / $3.8B | A |
| MPWR | Components & connectivity | $3.7B | $0.6B | 16% | 10% / 24% | no debt cost | net cash | $0.0B | $0.8B / $0.6B | A |
| AMD | Chip designers | $45.4B | $7.1B | 16% | 5% / 13% | 46.8x | net cash | $2.1B | $0.2B / $7.1B | B |
| META | Mega-cap platforms | $241.6B | $28.6B | 12% | 17% / 33% | 29.8x | 0.0x | $26.3B | $5.4B / $28.6B | A |
| CMI | Engines & machinery | $35.8B | $3.5B | 10% | 1% / 6% | 14.1x | 0.5x | $0.7B | $1.1B / $3.5B | B |
| PWR | Specialty contractors | $37.3B | $3.2B | 8% | 2% / 5% | 8.3x | 1.1x | $0.5B | $0.1B / $3.2B | B |
| EME | Specialty contractors | $19.8B | $1.5B | 7% | 3% / 7% | 172.3x | net cash | $0.5B | $0.7B / $1.5B | B |

## 4. Deficit concentration (FCF < 0)

| Symbol | FCF | Share of total deficit | Debt (V) | Debt change last ~2 quarters (V) | Funding inference (I) |
|---|---|---|---|---|---|
| AMZN | -$46.9B | 37% | $180.9B | $58.3B | debt rose — use of proceeds NOT verified |
| ORCL | -$28.7B | 22% | $129.5B | n/a | n/a |
| CRWV | -$20.4B | 16% | $24.9B | $10.8B | debt rose — use of proceeds NOT verified |
| SMCI | -$6.5B | 5% | $4.0B | -$0.1B | net cash — equity/cash funded |
| APLD | -$4.5B | 3% | $6.3B | $3.7B | debt rose — use of proceeds NOT verified |
| NBIS | -$3.7B | 3% | $4.1B | n/a | n/a |
| WULF | -$3.1B | 2% | $3.1B | n/a | n/a |
| CIFR | -$3.1B | 2% | $5.4B | $1.1B | debt rose — use of proceeds NOT verified |
| IREN | -$2.5B | 2% | $9.9B | $6.2B | debt rose — use of proceeds NOT verified |
| BIDU | -$2.2B | 2% | $5.9B | n/a | net cash — equity/cash funded |
| GLXY | -$2.1B | 2% | $6.3B | $3.7B | debt rose — use of proceeds NOT verified |
| COHR | -$1.8B | 1% | $4.0B | $0.8B | debt rose — use of proceeds NOT verified |
| CORZ | -$1.3B | 1% | $4.3B | $2.2B | debt rose — use of proceeds NOT verified |
| VNET | -$0.8B | 1% | $0.7B | n/a | net cash — equity/cash funded |
| AAOI | -$0.3B | 0% | $0.1B | $0.1B | debt rose — use of proceeds NOT verified |
| FN | -$0.2B | 0% | $0.1B | n/a | net cash — equity/cash funded |
| AMKR | -$0.2B | 0% | $2.5B | $1.1B | debt rose — use of proceeds NOT verified |
| HUT | -$0.1B | 0% | $0.3B | -$0.0B | n/a |
| MOD | -$0.0B | 0% | $0.7B | $0.3B | debt rose — use of proceeds NOT verified |

Total deficit across 19 names: -$128B.

## 5. Sector-matched tape

Return minus the median return of the same sub-sector (sub-sectors with ≥ 3 priced names). Positive = beat its own peers. Windows are trading days to the latest quote, not a hand-picked start date.

The "since 2026-10-30" window reproduces a hand-picked start (the day before the Nov 5 drop) so it can be compared with the fixed windows.

| v2 tier | n | rel 1w | rel 2w | rel 1m | rel 3m | rel since 2026-10-30 | raw 2w | raw 3m | raw since 2026-10-30 |
|---|---|---|---|---|---|---|---|---|---|
| Durable earner | 18 | +0.5% | +0.7% | +5.5% | +9.5% | +4.8% | +5.9% | -10.7% | -5.4% |
| Earner, peak-cycle risk | 7 | -2.4% | -2.3% | -2.5% | -4.1% | -3.8% | +6.6% | -28.9% | -17.0% |
| Earner, leveraged | 14 | +0.8% | +1.4% | -0.9% | +5.2% | -0.9% | +4.5% | -16.9% | -11.8% |
| Stretched (capex eats the cash) | 7 | +3.9% | +5.0% | -3.2% | -6.0% | +0.9% | +14.0% | -22.5% | -6.7% |
| Borrower, debt-funded | 4 | -1.0% | +2.4% | +0.8% | -11.2% | -0.7% | +3.3% | -21.4% | -6.7% |
| Borrower, pre-profit | 11 | -3.5% | -6.4% | -3.0% | -2.6% | -6.0% | +2.4% | -42.0% | -16.7% |
| Special (FCF screen does not apply) | 13 | +0.3% | -0.4% | -1.0% | +0.4% | -0.7% | -2.6% | -8.3% | -3.1% |
| Not screened | 8 | -1.1% | -3.3% | -1.2% | -8.2% | -3.0% | -2.2% | -29.0% | -14.7% |

### Same sub-sector, different balance sheet (median raw return)

| Sub-sector | Group A | 2w | 3m | Group B | 2w | 3m |
|---|---|---|---|---|---|---|
| Mega-cap platforms | earners (MSFT META AAPL) | -1.5% | +8.4% | leveraged/borrowers (GOOGL AMZN ORCL) | -3.5% | -20.9% |
| Chip designers | earners (NVDA AVGO AMD ARM QCOM) | +6.3% | -5.9% | leveraged/borrowers (MRVL INTC) | +5.2% | -39.9% |
| Semi equipment | earners (AMAT LRCX TER) | +6.9% | -35.1% | leveraged/borrowers (KLAC ENTG) | +9.9% | -13.5% |
| EDA software | earners (CDNS) | -2.1% | -4.4% | leveraged/borrowers (SNPS) | -2.1% | +8.3% |
| Servers & networking | earners (CSCO ANET) | +9.1% | -7.1% | leveraged/borrowers (DELL SMCI HPE) | -1.4% | -29.3% |
| Electrical / thermal / building | earners (VRT TT) | +3.6% | -20.4% | leveraged/borrowers (ETN MOD JCI GNRC) | +11.2% | -13.0% |
| Power gen / nuclear | earners (GEV BE) | -0.7% | -18.7% | leveraged/borrowers (CEG VST TLN) | +9.9% | -7.6% |
| Components & connectivity | earners (MPWR TEL) | +8.4% | +1.1% | leveraged/borrowers (COHR APH TTMI FN GLW AAOI) | +6.0% | -28.9% |
| Engines & machinery | earners (CMI) | -6.1% | -28.3% | leveraged/borrowers (CAT) | -3.0% | -35.1% |

## 6. Full table

| Symbol | Sub-sector | Price | v2 tier | Orig. | As of | Rev | FCF | Margin | Min/med 5y | Cover | ND/OCF | Lease-adj ND/OCF | 2w | 3m |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| GOOGL | Mega-cap platforms | $272.66 | Stretched (capex eats the cash) | Stretched | 2026-09-30 | $471.1B | $19.7B | 4% | 18%/21% | 51.0x | net cash | net cash | -3.5% | -20.9% |
| MSFT | Mega-cap platforms | $498.30 | Durable earner | Earner-fortress | 2026-09-30 | $346.4B | $60.0B | 17% | 20%/28% | 50.6x | net cash | 0.4x | -7.0% | +3.1% |
| META | Mega-cap platforms | $596.22 | Durable earner | Earner | 2026-09-30 | $241.6B | $28.6B | 12% | 17%/33% | 29.8x | 0.0x | 0.2x | -1.5% | +8.4% |
| SPCX | AI lab / space | $138.43 | Not screened (no-usd-cashflow) | Not screened | — | — | — | — | — | — | — | — | +12.0% | +1.1% |
| AMZN | Mega-cap platforms | $257.37 | Borrower, debt-funded | Borrower, debt-funded | 2026-09-30 | $797.5B | -$46.9B | -6% | -3%/1% | 23.3x | 0.4x | 1.1x | -1.1% | -0.5% |
| ORCL | Mega-cap platforms | $110.51 | Borrower, debt-funded | Borrower, debt-funded | 2026-08-31 | $71.8B | -$28.7B | -40% | -35%/12% | 4.5x | 2.0x | 2.9x | -4.0% | -24.6% |
| AAPL | Mega-cap platforms | $349.21 | Durable earner | Earner-fortress | 2026-09-26 | $478.8B | $136.1B | 28% | 24%/28% | 40.2x | 0.1x | 0.2x | +1.5% | +12.9% |
| CRWV | Neocloud / GPU rental | $44.91 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $9.9B | -$20.4B | -207% | -485%/-311% | -0.0x | 2.9x | 5.6x | +2.9% | -48.9% |
| NBIS | Neocloud / GPU rental | $96.92 | Borrower, debt-funded | Borrower, debt-funded | 2025-12-31 (stale) | $0.5B | -$3.7B | -695% | -695%/-10% | -9.9x | 1.0x | 4.1x | -19.5% | -55.8% |
| BABA | China platforms | $83.30 | Earner, leveraged | Earner | 2026-03-31 (stale) | $148.4B | $11.0B* | 7% | 7%/17% | 5.1x | n/a | n/a | -22.9% | -30.2% |
| BIDU | China platforms | $66.38 | Borrower, pre-profit | Borrower, pre-profit | 2025-12-31 (stale) | $18.5B | -$2.2B | -12% | -12%/10% | -2.1x | n/a | n/a | -16.5% | -28.8% |
| TCEHY | China platforms | $44.34 | Not screened (no-cik) | Not screened | — | — | — | — | — | — | — | — | -18.1% | -23.6% |
| NVDA | Chip designers | $145.98 | Durable earner | Earner-fortress | 2026-07-26 | $303.0B | $127.0B | 42% | 14%/44% | 425.8x | net cash | net cash | -19.6% | -32.0% |
| AVGO | Chip designers | $346.65 | Durable earner | Earner-fortress | 2026-08-02 | $89.1B | $39.4B | 44% | 38%/49% | 13.7x | 0.9x | 0.9x | +18.9% | -5.9% |
| AMD | Chip designers | $489.19 | Durable earner | Earner-fortress | 2026-09-26 | $45.4B | $7.1B | 16% | 5%/13% | 46.8x | net cash | net cash | +21.0% | +3.4% |
| MRVL | Chip designers | $138.47 | Earner, leveraged | Earner-fortress | 2026-08-01 | $9.5B | $1.7B | 18% | 15%/18% | 7.2x | 0.5x | 0.6x | +3.7% | -41.6% |
| CBRS | Chip designers | $86.96 | Not screened (no-usd-cashflow) | Not screened | — | — | — | — | — | — | — | — | +6.4% | -55.7% |
| ARM | Chip designers | $177.17 | Durable earner | Earner-fortress | 2026-03-31 (stale) | $4.9B | $1.0B | 20% | 4%/20% | — | net cash | net cash | +6.3% | -27.2% |
| QCOM | Chip designers | $162.01 | Durable earner | Earner-fortress | 2026-09-27 | $43.1B | $8.7B | 20% | 15%/27% | 12.6x | 0.6x | 0.7x | +3.4% | +0.8% |
| INTC | Chip designers | $55.72 | Earner, leveraged | Earner | 2026-09-26 | $59.9B | $3.8B | 6% | -29%/-15% | 1.5x | net cash | net cash | +6.6% | -38.1% |
| TSM | Foundry & packaging | $352.01 | Not screened (no-us-gaap) | Not screened | — | — | — | — | — | — | — | — | -0.3% | -16.0% |
| MU | Memory & storage | $690.44 | Earner, peak-cycle risk | Earner-fortress | 2026-09-03 | $133.2B | $59.0B | 44% | -39%/4% | 937.2x | net cash | net cash | +5.2% | -28.6% |
| ASML | Semi equipment | $1356.20 | Not screened (no-usd-cashflow) | Not screened | — | — | — | — | — | — | — | — | -0.0% | -23.1% |
| ASX | Foundry & packaging | $30.48 | Not screened (no-us-gaap) | Not screened | — | — | — | — | — | — | — | — | +2.6% | -16.5% |
| AMKR | Foundry & packaging | $34.13 | Borrower, debt-funded | Borrower, debt-funded | 2026-09-30 | $7.5B | -$0.2B | -2% | 3%/5% | 9.7x | 0.1x | 0.2x | +11.9% | -32.1% |
| SNPS | EDA software | $430.91 | Earner, leveraged | Earner | 2026-07-31 | $9.4B | $2.7B | 29% | 19%/28% | 1.3x | 2.2x | 2.5x | -2.1% | +8.3% |
| CDNS | EDA software | $304.88 | Durable earner | Earner-fortress | 2026-09-30 | $6.1B | $1.8B | 29% | 24%/30% | 14.0x | 0.4x | 0.5x | -2.1% | -4.4% |
| CRDO | Interconnect silicon | $117.76 | Earner, peak-cycle risk | Earner-fortress | 2026-08-01 | $1.6B | $0.4B | 28% | -45%/7% | — | net cash | net cash | +4.8% | -48.9% |
| ALAB | Interconnect silicon | $211.60 | Earner, peak-cycle risk | Earner-fortress | 2026-09-30 | $1.6B | $0.3B | 22% | -50%/6% | — | net cash | net cash | +17.9% | -25.7% |
| DELL | Servers & networking | $312.62 | Earner, leveraged | Earner | 2026-07-31 | $151.2B | $8.6B | 6% | 1%/7% | 8.9x | 1.9x | 2.0x | -1.4% | -29.3% |
| SMCI | Servers & networking | $23.84 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $54.0B | -$6.5B | -12% | -18%/-9% | 18.4x | n/a | n/a | -12.0% | -36.0% |
| EQIX | Data-center REITs | $1018.05 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | +2.1% | -4.4% |
| DLR | Data-center REITs | $174.06 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -0.4% | -8.7% |
| VRT | Electrical / thermal / building | $185.05 | Earner, peak-cycle risk | Earner-fortress | 2026-09-30 | $13.1B | $3.1B | 24% | -4%/11% | 73.2x | net cash | net cash | +4.7% | -29.4% |
| APLD | Crypto-to-AI hosts | $13.98 | Borrower, pre-profit | Borrower, pre-profit | 2026-08-31 | $0.9B | -$4.5B | -511% | -692%/-349% | -2.9x | 14.1x | 14.5x | -1.3% | -48.6% |
| CSCO | Servers & networking | $94.70 | Durable earner | Earner-fortress | 2026-10-24 | $67.0B | $13.7B | 21% | 19%/23% | 11.8x | 0.4x | 0.5x | -1.1% | -14.7% |
| HPE | Servers & networking | $45.47 | Earner, leveraged | Earner | 2026-07-31 | $41.9B | $4.2B | 10% | 2%/5% | 2.4x | 2.1x | 2.4x | +3.0% | -14.9% |
| GEV | Power gen / nuclear | $756.64 | Earner, peak-cycle risk | Earner-fortress | 2026-09-30 | $44.0B | $17.1B | 39% | -2%/3% | — | net cash | net cash | -1.8% | -20.9% |
| CEG | Power gen / nuclear | $252.03 | Stretched (capex eats the cash) | Stretched | 2026-06-30 | $31.3B | $0.3B | 1% | -31%/-17% | 5.9x | 4.4x | 4.5x | +5.2% | -7.6% |
| VST | Power gen / nuclear | $124.11 | Earner, leveraged | Earner | 2026-09-30 | $20.6B | $2.6B | 13% | -10%/7% | 3.8x | 3.2x | 3.3x | +9.9% | -8.9% |
| ETR | Regulated utilities | $106.17 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -3.7% | +1.5% |
| TLN | Power gen / nuclear | $355.91 | Earner, leveraged | Earner | 2026-09-30 | $4.0B | $0.4B | 10% | -1%/8% | 0.3x | 12.0x | 12.0x | +12.5% | +13.2% |
| NEE | Regulated utilities | $83.81 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -5.0% | +0.2% |
| D | Regulated utilities | $66.67 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -4.3% | +0.1% |
| OKLO | Power gen / nuclear | $20.84 | Not screened (no-usd-cashflow) | Not screened | — | — | — | — | — | — | — | — | +8.5% | -50.5% |
| WDC | Memory & storage | $296.78 | Earner, peak-cycle risk | Earner-fortress | 2026-10-02 | $14.5B | $4.3B | 30% | -20%/4% | 48.8x | net cash | net cash | +10.9% | -35.4% |
| SNDK | Memory & storage | $n/a | Earner, peak-cycle risk | Earner-fortress | 2026-10-02 | $29.0B | $17.4B | 60% | -15%/-4% | 599.8x | net cash | net cash | n/a | n/a |
| STX | Memory & storage | $521.39 | Earner, peak-cycle risk | Earner-fortress | 2026-10-02 | $13.8B | $4.2B | 30% | 8%/10% | 22.3x | 0.1x | 0.2x | +11.8% | -38.7% |
| AMAT | Semi equipment | $338.93 | Durable earner | Earner-fortress | 2026-07-26 | $30.8B | $5.6B | 18% | 18%/21% | 33.0x | net cash | net cash | +6.2% | -31.2% |
| LRCX | Semi equipment | $203.68 | Durable earner | Earner-fortress | 2026-09-27 | $26.1B | $6.5B | 25% | 15%/27% | 63.9x | net cash | net cash | +10.0% | -35.1% |
| KLAC | Semi equipment | $141.48 | Earner, leveraged | Earner-fortress | 2026-09-30 | $14.5B | $4.0B | 28% | 28%/31% | 2.2x | 0.7x | 0.8x | +9.0% | -23.1% |
| ANET | Servers & networking | $189.71 | Durable earner | Earner-fortress | 2026-09-30 | $11.9B | $5.0B | 42% | 10%/34% | 7883.7x | net cash | net cash | +19.2% | +0.6% |
| BE | Power gen / nuclear | $168.08 | Earner, peak-cycle risk | Earner | 2026-09-30 | $3.8B | $0.4B | 11% | -34%/-11% | 15.9x | net cash | 0.2x | +0.3% | -16.6% |
| IREN | Crypto-to-AI hosts | $14.41 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $0.7B | -$2.5B | -354% | -146%/-96% | -9.4x | 2.6x | 2.7x | -20.1% | -65.6% |
| AEP | Regulated utilities | $124.97 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -1.4% | +3.3% |
| CIFR | Crypto-to-AI hosts | $6.48 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $0.1B | -$3.1B | -2108% | -1980%/-230% | -2.6x | n/a | n/a | +16.8% | -58.9% |
| COHR | Components & connectivity | $214.93 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $7.9B | -$1.8B | -23% | -14%/3% | 0.3x | n/a | n/a | +26.6% | -25.8% |
| APO | Financials | $116.34 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -0.8% | -12.3% |
| BX | Financials | $116.03 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -3.2% | -19.1% |
| GS | Financials | $848.06 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -2.4% | -18.4% |
| APH | Components & connectivity | $75.62 | Earner, leveraged | Earner | 2026-09-30 | $33.0B | $5.1B | 15% | 11%/14% | 12.0x | 1.9x | 2.0x | +5.6% | -3.7% |
| MPWR | Components & connectivity | $1295.86 | Durable earner | Earner-fortress | 2026-09-30 | $3.7B | $0.6B | 16% | 10%/24% | — | net cash | net cash | +14.5% | -1.6% |
| TTMI | Components & connectivity | $68.00 | Stretched (capex eats the cash) | Stretched | 2026-09-28 | $3.8B | $0.0B | 0% | -0%/2% | 9.2x | 2.3x | 2.6x | +9.3% | -38.5% |
| TER | Semi equipment | $227.43 | Durable earner | Earner-fortress | 2026-09-27 | $5.0B | $1.0B | 20% | 13%/16% | 147.1x | net cash | net cash | +6.9% | -39.5% |
| ENTG | Semi equipment | $138.14 | Earner, leveraged | Earner | 2026-09-26 | $3.5B | $0.6B | 17% | -3%/8% | 3.4x | 3.6x | 3.8x | +10.7% | -3.8% |
| FN | Components & connectivity | $311.74 | Borrower, debt-funded | Borrower, debt-funded | 2026-09-25 | $5.1B | -$0.2B | -4% | 0%/6% | 1634.0x | net cash | net cash | +6.4% | -28.6% |
| GLW | Components & connectivity | $106.00 | Earner, leveraged | Earner | 2026-09-30 | $17.7B | $2.5B | 14% | 5%/7% | 8.0x | 1.4x | 1.9x | +2.5% | -29.3% |
| CLS | Contract manufacturers | $240.23 | Stretched (capex eats the cash) | Stretched | 2026-09-30 | $18.2B | $0.5B | 3% | 1%/3% | 20.7x | net cash | net cash | +16.8% | -19.0% |
| JBL | Contract manufacturers | $246.35 | Stretched (capex eats the cash) | Stretched | 2026-08-31 | $36.0B | $1.4B | 4% | 1%/3% | 6.5x | 0.8x | 1.3x | +4.2% | -21.3% |
| ETN | Electrical / thermal / building | $330.53 | Earner, leveraged | Earner | 2026-09-30 | $32.0B | $3.8B | 12% | 8%/12% | 6.4x | 3.6x | 3.8x | +1.1% | -21.2% |
| MOD | Electrical / thermal / building | $134.52 | Stretched (capex eats the cash) | Stretched | 2026-09-30 | $3.6B | -$0.0B | -0% | -1%/3% | 11.3x | 3.5x | 4.4x | +47.2% | -32.0% |
| CORZ | Crypto-to-AI hosts | $13.36 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $0.6B | -$1.3B | -223% | -141%/-10% | — | 7.7x | 7.9x | +17.4% | -25.0% |
| OWL | Financials | $9.02 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -8.8% | -22.8% |
| TEL | Components & connectivity | $211.18 | Durable earner | Earner-fortress | 2026-09-25 | $19.9B | $3.4B | 17% | 10%/17% | 32.2x | 0.9x | 1.0x | +2.3% | +3.8% |
| SANM | Contract manufacturers | $154.75 | Stretched (capex eats the cash) | Stretched | 2026-10-03 | $14.5B | $0.5B | 4% | 0%/3% | 5.6x | 0.4x | 0.7x | +18.8% | -18.1% |
| TT | Electrical / thermal / building | $401.96 | Durable earner | Earner-fortress | 2026-09-30 | $23.2B | $3.8B | 16% | 8%/12% | 19.2x | 0.6x | 0.8x | +2.4% | -11.4% |
| JCI | Electrical / thermal / building | $136.04 | Earner, leveraged | Earner | 2026-09-30 | $25.7B | $3.4B | 13% | 4%/6% | 4.3x | 2.0x | 2.4x | +3.5% | -4.9% |
| CMI | Engines & machinery | $421.34 | Durable earner | Earner | 2026-09-30 | $35.8B | $3.5B | 10% | 1%/6% | 14.1x | 0.5x | 0.7x | -6.1% | -28.3% |
| CAT | Engines & machinery | $537.24 | Earner, leveraged | Earner | 2026-09-30 | $77.8B | $11.3B | 14% | 11%/13% | — | 2.0x | 2.0x | -3.0% | -35.1% |
| FIX | Specialty contractors | $1113.22 | Earner, peak-cycle risk | Earner-fortress | 2026-09-30 | $5.3B | $2.4B | 46% | 5%/9% | 125.1x | net cash | net cash | +15.4% | -32.8% |
| EME | Specialty contractors | $636.21 | Durable earner | Earner | 2026-09-30 | $19.8B | $1.5B | 7% | 3%/7% | 172.3x | net cash | net cash | +6.9% | -18.1% |
| PWR | Specialty contractors | $587.50 | Durable earner | Earner | 2026-09-30 | $37.3B | $3.2B | 8% | 2%/5% | 8.3x | 1.1x | 1.3x | +15.4% | -8.1% |
| CCJ | Power gen / nuclear | $61.42 | Not screened (no-us-gaap) | Not screened | — | — | — | — | — | — | — | — | -10.1% | -40.1% |
| BN | Financials | $38.95 | Not screened (no-us-gaap) | Not screened | — | — | — | — | — | — | — | — | -6.7% | -6.6% |
| BLK | Financials | $1136.69 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -2.9% | -1.7% |
| KKR | Financials | $92.11 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | -6.3% | -15.1% |
| IRM | Data-center REITs | $108.78 | Special (FCF screen does not apply) | Special | — | — | — | — | — | — | — | — | +3.1% | -10.9% |
| GDS | China data centers | $14.76 | Not screened (no-usd-cashflow) | Not screened | — | — | — | — | — | — | — | — | -32.8% | -55.1% |
| VNET | China data centers | $2.19 | Borrower, pre-profit | Borrower, pre-profit | 2025-12-31 (stale) | $0.5B | -$0.8B | -151% | n/a/n/a | 1.3x | net cash | 2.2x | -30.5% | -67.4% |
| GLXY | Crypto-to-AI hosts | $12.32 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $37.0B | -$2.1B | -6% | -2%/-1% | — | n/a | n/a | -5.1% | -47.9% |
| WULF | Crypto-to-AI hosts | $11.58 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $0.2B | -$3.1B | -1631% | -702%/-209% | -2.0x | n/a | n/a | +14.9% | -26.0% |
| HUT | Crypto-to-AI hosts | $55.80 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $0.3B | -$0.1B* | -20% | -59%/-42% | -4.0x | n/a | n/a | +21.4% | -31.0% |
| GNRC | Electrical / thermal / building | $205.02 | Earner, leveraged | Earner | 2026-09-30 | $4.6B | $0.4B | 9% | -1%/8% | 7.3x | 1.5x | 1.7x | +19.0% | -0.5% |
| AAOI | Components & connectivity | $39.46 | Borrower, pre-profit | Borrower, pre-profit | 2026-09-30 | $0.7B | -$0.3B | -42% | -78%/-9% | -13.1x | n/a | n/a | -15.8% | -68.4% |

\* no capex line found in filings — FCF equals OCF (overstated).

## Data caveats

- Non-USD or non-us-gaap filers (e.g. TSM, ASML, BABA, BIDU, GDS, VNET) and Tencent are not screened, not approximated with FX.
- Debt is the latest balance-sheet total from filing tags; names with no debt tag and ~zero interest are treated as no debt (I). Lease liabilities are shown but not added to debt in the tier rules.
- Capex is PP&E purchases only; acquisitions and finance-lease principal are not capex here.
- "Funding inference" and every tier label are inferences, not statements from the companies.
- Sub-sector map is the script's own judgement (see top of the script).
