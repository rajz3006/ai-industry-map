# Sweep Setups tab — status tracker

Spec: [docs/SWEEP_STRATEGY_SPEC.md](docs/SWEEP_STRATEGY_SPEC.md) · Branch: `feat/sweep-setups` · Lead: orchestrator (does not write code)

Legend: ⬜ not started · 🟡 in progress · ✅ done · ❌ blocked (add a note)

## Decisions (lead)

| # | Decision | Why |
|---|---|---|
| D1 | Tab name **"Sweep Setups"**, tab key `sweep`. Grantable. Default: member yes, user no. | Plain name. Same access level as Opportunities. |
| D2 | Build in **TypeScript inside this app** (`src/lib/sweep/`), not as a separate Python service. | The app is one Next.js app on Vercel with no backend server. The spec's main rule stays: one pure engine for the scanner and the backtester. |
| D3 | Universe = the US symbols in the Markets tab (`allUSSymbols`). | User request. |
| D4 | Data = Alpaca daily bars, **split-adjusted only**, SIP feed if the plan allows it (else IEX, with a note), about 10 years + 260 warm-up sessions. Completed sessions only. | The key is already set up. The spec's pool levels need split-only prices. |
| D5 | Backtest = the same engine replayed bar by bar for each symbol, plus pooled results, baselines (buy and hold, displacement only, random entry), costs ×1 and ×2, by year, by trend, in-sample (2014–2020) and out-of-sample (2021+) split, and a portfolio simulation on $100,000 with the spec's caps. | "Best way" to see how the strategy works for each symbol and for all symbols together. |
| D6 | Not in v1: alerts, a broker-linked paper ledger, PNG chart snapshots, static HTML output, Jinja. | Each depends on an open question (alert channel, broker). The in-app tab replaces the static pages. |
| D7 | All text a user sees follows **ASD-STE100** (short sentences, active voice, one idea per sentence, plain words). | User request. |
| D8 | Survivorship note on every backtest view: the universe is today's map symbols only. | Alpaca has no delisted-symbol universe. |

## Wave 1 — parallel

### Agent A — Rule engine (pure, no I/O)

| # | Item | Status | Notes |
|---|---|---|---|
| A.1 | Shared types contract `src/lib/sweep/types.ts` (bars, params, pools, states, checklist, plan, trades, funnel, symbol payload) | ✅ | Contract ready: `SweepBar`, `SweepParams` + `DEFAULT_SWEEP_PARAMS` (camelCase spec keys), `Pool`, `Setup`, `Trade` (+ `legs` for costs), `Funnel`, `Marker`, `ChecklistStep`, `SidePlan`, `SymbolSnapshot`, `EngineResult`. |
| A.2 | Indicators: Wilder ATR(14) prev-bar, 20-day avg volume before t, MACD(12,26,9) histogram | ✅ | `indicators.ts`. MSFT Dec 4: ATR 15.66, hist −4.92 match. Avg vol 27.53M on SIP vs spec 27.4M (feed). |
| A.3 | Pool detection (swing + prior-week, long and short), unswept filter, target candidates | ✅ | `pools.ts`. Short side = long rules on a negated view, so it mirrors exactly. Dec 4 pools 446.13 / 495.90 match. |
| A.4 | Per-side state machine (steps 1–4), resume at s+1, one trade per side | ✅ | `engine.ts` `runSweepEngine(bars, params)`. `displacementOnly` param for the baseline. A replayed signal dated before an already-examined bar is dropped as `stale` (no look-ahead; `allowRetroactiveSignals` to keep it). 0 such cases on MSFT. |
| A.5 | Trade simulation: entry, stop, partial, breakeven, target, time stop, fill order, gap skip | ✅ | `simulate.ts`. Gross prices; `Trade.legs` carry each fill + `atOpen` for costs. All 6 spec MSFT trades match to the cent and 0.01 R. |
| A.6 | Current state + checklist + trade plan for today; funnel counts; chart markers | ✅ | `snapshot.ts` `buildSymbolSnapshot(symbol, bars, params, opts)`. Dec 4: both IDLE, floor 422.64, ceiling 519.39, min range 23.5, headline per spec. Funnel adds `sweepDays` (MSFT long 228 = spec). |
| A.7 | Unit tests: boundaries, pools, mirror, no look-ahead, fill rules | ✅ | `tests/sweepEngine.test.ts`: 28 pass, incl. MSFT acceptance. Extra MSFT short 2020-03-03 (rvol 1.508 on SIP volume) is a data-feed difference; dispRvol 1.509 gives exactly the spec's 6. |

### Agent B — Data layer

| # | Item | Status | Notes |
|---|---|---|---|
| B.1 | Daily-bar provider interface + Alpaca provider (split-adjusted, paged, ~10 y) | ✅ | `src/lib/sweep/data.ts`: `createAlpacaProvider()` (getDailyBars / getDailyBarsMany / getTotalReturnCloses (`adjustment=all`) / getSplits). **SIP feed works** for history (free plan refuses only the last 15 min). IEX has no daily bars before 2020. `adjustment=split` scales volume too (checked on NVDA 2024-06-10). **SIP history starts 2016-01-04**, so in-sample is 2016–2020, not 2014–2020. TCEHY (OTC) has no SIP data. `alpacaGetMultiBars` got an optional `{feed, maxPages}` arg (old callers unchanged). |
| B.2 | Completed-session rule (no partial bar), US market calendar | ✅ | `src/lib/sweep/calendar.ts`: rule-based NYSE holidays + 1 PM early closes 2014–2027, `lastCompletedSession(now)` (close + 30 min). Alpaca returns today's live bar if asked; the provider drops it. |
| B.3 | Data checks → `DATA_ERROR` with reason | ✅ | `checkBars()`. A problem in the last 260 bars → DATA_ERROR. An older problem cuts the history (note says where it starts). A >40% move passes if a split explains it or volume ≥1.2× and the next close holds ≥half (latest bar: volume ≥2×). Universe: 93/94 ok. TCEHY fails ("No price data."). Follow-up: a flat bar (high = low) or a bar that repeats the day before's OHLC is now also a problem anywhere in history, so the kept history is clean and continuous. Cut starts: NBIS 2024-10-21, ASX 2021-10-26 (was 2018-05-01), SMCI 2020-01-14, VRT 2019-12-02, OKLO 2023-10-24 (was 2022-12-05), CIFR 2021-08-16 (new), CORZ 2024-01-24, OWL 2020-12-14, WULF 2020-12-11. Lowest kept ATR is 0.49% of price (OKLO). MSFT unchanged. Cache keys bumped: `sweep:bars:v2`, service `sweep:list:v3` / `sweep:pooled:v3`. |
| B.4 | Cache (shared cache, valid until the next close) | ✅ | One sharedCache key per symbol per completed session (`sweep:bars:v2:SYM:session:start`), compact column arrays, ≤106 KB/symbol, ~7.4 MB universe. KV only when Upstash is set (file KV rewrites one file per write). Full refetch once per session (no 10-session patch: cheap, and late fixes land). Cold universe load ≈2 s / 30 Alpaca requests; other instance from KV ≈0.5 s. |
| B.5 | MSFT data check vs spec (Dec 4 close 450.00, ATR 15.66, 20-day avg vol 27.4M) | ✅ | `tests/fixtures/msft_daily.json` (2,514 bars, 2016-12-05 → 2026-12-04). All prices match the spec exactly (close 450.00, ATR 15.66, pools 446.13/495.90, floor 422.64, ceiling 519.39, hist −4.92, all 6 entry prices). **Volume is ~0.5% above the reference**: 20-day avg 27.53M (spec 27.4M) → min vol 41.29M (spec 41.1M); Jun 26 rvol 4.31 (spec 4.32). Source: SIP vs the reference's vendor. |

## Wave 2 — parallel, after Wave 1

### Agent C — Backtest reports + API

| # | Item | Status | Notes |
|---|---|---|---|
| C.0 | API response types `src/lib/sweep/apiTypes.ts` (list rows, symbol detail, backtest report, pooled report) — written first for Agent D | ✅ | `SweepListResponse` (rows: `SweepListRow`), `SweepSymbolResponse` (snapshot + `SymbolBacktestReport`, both null on DATA_ERROR), `SweepPooledResponse` (`PooledSide`, `PortfolioResult`, `notProven`), `TradeStats`, `SweepDataNote`, `SweepFlag`. Defaults `DEFAULT_COST_PARAMS`, `DEFAULT_PORTFOLIO_PARAMS`. |
| C.1 | Stats: count, win rate, avg/median R, total R, PF, max DD (R and %), days held, exit reasons, bootstrap 90% CI | ✅ | `src/lib/sweep/report.ts` `computeStats` (net R; DD % on a compounding curve at riskPct per trade; seeded bootstrap, 2,000 resamples). |
| C.2 | Baselines: buy and hold, displacement only, random entry (1,000 runs) | ✅ | B&H on total-return closes (dividends in) from the first scanned bar. Displacement only = engine with `displacementOnly: true`. Random entry: same count per symbol/side, each keeps the real trade's stop width (ATR) and target distance (R), same fill rules, seeded; halted/flat stretches (ATR < 0.2% of price) are not drawn. |
| C.3 | Costs ×1 and ×2; by year; by trend; 2014–2020 vs 2021+ | ✅ | Costs from `Trade.legs` (5 bps/side, +10 bps on stop/breakeven/gap exits, commission 0, all params), R over planned risk. Gross, ×1, ×2; by entry year; by trend; in-sample 2016–2020 vs 2021+; pooled also "every symbol except MSFT". |
| C.4 | Pooled results + portfolio simulation with caps ($100,000) | ✅ | `src/lib/sweep/portfolio.ts`: `buildPooledReport`, `simulatePortfolio` (all spec caps, ranking R/ATR → rvol → A–Z, skip counts per cap), equal-weight B&H. Category = map node layer. |
| C.5 | `/api/sweep` (list) and `/api/sweep?symbol=` (detail), auth-wrapped, cached | ✅ | Also `?view=pooled`. `withAuth` tab `sweep`, `private, no-store`, maxDuration 60. List (62 KB) + pooled (125 KB) cached per session (KV only with Upstash). Cold list+pooled ≈4.5 s (incl. Alpaca), warm <1 ms; symbol detail 35–130 ms. |
| C.6 | Tab key `sweep` added to TAB_DEFS + types + tests | ✅ | `TabKey` + `TAB_DEFS` (after `catalyst`), grantable, default member yes / user no; `tests/config.test.ts` updated. Note: a tab matrix already saved in the KV does not gain `sweep` by itself — the admin ticks it for members once. |

### Agent D — Tab UI

| # | Item | Status | Notes |
|---|---|---|---|
| D.1 | List view: every symbol, flags (Buy signal / Short signal / In progress / Waiting), sort by furthest step | ✅ | `src/components/SweepSetups.tsx`: intro, filter chips with counts, sort (API order = closest to a signal / A–Z / best backtest), table with flag badge, 4-dot steps, pools in ATR, next deadline, backtest trades + total R. Row click → in-tab detail with Back (list stays mounted). Verified live on 94 symbols. |
| D.2 | Symbol detail: headline, figure tiles, chart (candles, volume, pools, zones, letters, levels), long/short checklists, trade plan | ✅ | `sweep/SymbolDetail.tsx` + `sweep/SweepChart.tsx` (hand-drawn SVG, 2 panes, pools/zones/letters/trade lines/last-price tag/legend, hover readout). Failed-before-step-2 letters hidden behind a toggle; failed setup shown as a note on its checklist. Checklists side by side (stacked on phones), plan table, data note. |
| D.3 | Symbol backtest: stats long/short, trade list, funnel, baselines | ✅ | `sweep/BacktestParts.tsx`: stats long/short, verdict, small-sample + survivorship warnings, running-total-R curve, funnel bars, baselines with plain notes, costs ×0/×1/×2, in/out of sample + trend, by year, trade list (click shades the trade on the chart). |
| D.4 | Pooled backtest summary view | ✅ | `sweep/PooledView.tsx`: pooled stats + all breakdowns, excluding-MSFT row, "Not proven" box when `notProven`, $100,000 account test vs equal-weight buy and hold, skipped-by-cap counts, per-symbol table sortable by total R → opens the symbol page. |
| D.5 | Light/dark, 380 px wide, ASD-STE100 text | ✅ | Colors from CSS vars (`--sweep-*` added for both themes). Checked live in headless Chromium at 1200 and 380 px, light and dark: no sideways page overflow (tables scroll in their own box, chart scales). Plain-word loading/error states with Try again; no mock fallback. |

## Wave 3 — verify

| # | Item | Status | Notes |
|---|---|---|---|
| V.1 | MSFT parity: the 6 trades in the spec table | ✅ | Agent E. A separate Python rewrite of the spec rules (not the TS engine) and the engine agree on `tests/fixtures/msft_daily.json`: all 6 spec trades (dates, entry, stop, target, reason, R) plus the known extra short 2020-03-03 (rvol 1.5082). The same rewrite also matches the engine on 12 live symbols (~95 trades; one 1-cent rounding difference). Live `getSweepSymbol("MSFT")` gives the same trades. |
| V.2 | MSFT June 2026 long step by step; Nov 2026 failed displacement; Nov 2026 short | ✅ | Jun 25 sweeps the Mar 30 swing 356.28 (low 349.20). Jun 26 displacement: 1.71 ATR, close at 82.8%, rvol 4.31 (spec 4.32: SIP volume). Holds on Jun 29 and Jun 30. Jul 1 signal: close 384.28 > 380.50. Entry Jul 2 at 384.48. Nov 25: low 477.39, 0.96 ATR, 0.87× volume, fails at step 2, no long trade in Nov. Short: Nov 4 sweeps the Oct 13 swing 551.15, D Nov 5, signal Nov 11, entry Nov 12 at 521.10, target 477.15 on Dec 1, +1.05 R. |
| V.3 | MSFT state after Dec 4 close (pools 446.13 / 495.90, floor 422.64, ceiling 519.39, min range 23.5, min vol 41.1M) | ✅ | Fixture and live: both IDLE. 446.13 (prior-week low) / 495.90 (prior-week high), floor 422.64, ceiling 519.39, ATR 15.66, min range 23.5, hist −4.92, close 450.00. Min volume is 41.29M, not 41.1M (the known ~0.5% SIP volume difference). The live chart's 121 bars (Jun 15 to Dec 4) are the same as the fixture. |
| V.4 | `npm test`, `npm run lint`, `npm run build` clean | ✅ | `npm test` 243/243 pass. `npx tsc --noEmit` clean. `npm run lint`: 1 error + 14 warnings, all in `research/` and `scripts/` (the error is the old parse error in `research/trading-backtests/inj.js`). 0 in `src/` and `tests/`. `npm run build` passes and builds `/api/sweep`. The first build failed for a short time on a missing `./terms` import in `BacktestParts.tsx`, while Agent F was still adding that file. |
| V.5 | Browser check: list, detail, backtest, light/dark, 380 px | ✅ | Agent F. ≤560 px: long/short tables (stats, plan, baselines, costs, period/trend, trades) become stacked rows: label on its own line, values in a 2- or 3-column grid with small labels. By-year and per-stock tables wrap headers. ≤480 px list keeps stock, status, L/S step dots, backtest. Chart: price pane 320 px on phones, all line labels in one right-edge column that pushes overlaps apart, only nearest pools labelled on phones. `InfoTip` got an opt-in `floating` prop (portal, fixed, viewport-clamped, opens on tap); default unchanged for other tabs. Shots `sweep-shots/*-v2.png`: 0 px page overflow and 0 table overflow at 380 and 1200, light and dark. |
| V.6 | Text review against ASD-STE100 | ✅ | Agent F. UI strings in `SweepSetups.tsx` + `sweep/*` rewritten; one plain explanation per term in `sweep/terms.ts` (pool, floor, ceiling, sweep, displacement, hold, momentum, ATR, MACD, R, 1R, profit factor, largest drop, exits, basis point, in/out of sample, a-year growth). "Sweep floor/ceiling" tiles → "Floor"/"Ceiling". Server strings (snapshot/report/service/portfolio/data) not edited: rewrites listed in Agent F's report for routing. |

## Research R1 — 2026 rotation test (no stops, 5 slots)

Asked by Raj on 2026-12-07. Research only (scripts in `research/trading-backtests/sweep-rotation/`, not deployed). Lead rules: Jan 2–Dec 4 2026, long only, $100k, 5 equal slots (20% of current equity), next-open entry, no stop/no target, hold until rotated out, mark open holdings at the Dec 4 close. Signal types: (A) displacement (step 2), (B) full 4-of-4 signal. Rotation when 5 slots are full: (1) swap the worst holding only if it is below its entry; (2) always swap the worst holding. Baselines: QQQ, SPY, equal-weight Markets stocks in 2026, original strategy with stops in 2026.

| # | Item | Status | Notes |
|---|---|---|---|
| R1.1 | Signal lists 2026 (A and B) from the engine | ✅ | 64 A, 23 B. Engine scan suppresses events while a trade is open, so trySetup is replicated in the script; it matches all 19,980 engine long setups and all 2026 engine trades. |
| R1.2 | Rotation simulator + 4 runs + baselines | ✅ | A1 +13.4%, A2 −6.0%, B1 +3.3%, B2 +6.8%; SPY +7.4%, QQQ +7.1%, equal-weight +10.1%, original with stops −0.6% long / +3.1% long+short. |
| R1.3 | Report: equity, return, max drop, trades, rotations, holdings now | ✅ | `research/trading-backtests/sweep-rotation/RESULTS.md` + CSVs. Max drawdowns 41–52% (all troughs Nov 20); A1 is mostly HPE + ASX. |

## Research R2 — exits for falling markets on A1 and B2

Asked by Raj on 2026-12-07. Same rules as R1, plus one exit. (a) Trailing stop: if a close is more than 20% below the highest close since entry, sell at the next open (also test 15% and 25%). (b) Market filter: if QQQ closes below its 50-day average, sell everything at the next open and take no new buys. When QQQ closes back above, take buys again: (b-new) only new signals; (b-rebuy) buy back the stocks that were sold, at the next open (also test 100-day). (c) Both (a 20%) and (b-rebuy) together.

| # | Item | Status | Notes |
|---|---|---|---|
| R2.1 | Trailing stop runs (15/20/25%) on A1 and B2 | ✅ | 20%: A1 +48.7%, B2 +21.3% (drawdown ~41% → 22–24%). Setting-sensitive: A1 +47/+49/+17%, B2 −7/+21/+22% at 15/20/25%. |
| R2.2 | QQQ filter runs (50/100-day, new / rebuy) on A1 and B2 | ✅ | All lose (−15% to −43%): skipped the Feb–Mar entries and whipsawed 13× (50d) / 7–8× (100d); all cash from Oct 30. |
| R2.3 | Combined run + report | ✅ | Trail 20% + QQQ 50 rebuy: A1 −23.8%, B2 −23.1%. Report: `research/trading-backtests/sweep-rotation/RESULTS.md` (R2 section). Exits picked after seeing 2026; needs 2016–2025 check. |

## Research R3 — durable earners only (20 stocks)

Asked by Raj on 2026-12-07. Universe = the 20 "Durable earner" stocks from `reports/earners-vs-borrowers-v2-2026-11-19.json`: MSFT META AAPL NVDA AVGO AMD ARM QCOM CDNS CSCO AMAT LRCX ANET MPWR TER TEL TT CMI EME PWR. Runs: A1 and B2 with a 20% trailing stop, 2026 (also no-stop base and 15/25% for context). Baselines: equal weight of the 20, QQQ, SPY. Output: `RESULTS-R3.md`. Note: the tier is from Nov 2026 data, so it carries some hindsight.

| # | Item | Status | Notes |
|---|---|---|---|
| R3.1 | Signals 2026 on the 20 + runs + baselines | ✅ | Only 12 A / 5 B signals (9 of 20 stocks). Trail 20%: A1 +30.5% (DD 20%), B2 +32.7% (DD 13%), avg 39–53% invested; no exit: +3.1% / +8.5%. EW 20 +16.8%, QQQ +7.1%, SPY +7.4%. ARM's +146–161% exit is nearly all the gain. `RESULTS-R3.md`. |

## Research R4 — improve A1 + 20% trailing stop (deep dive)

Asked by Raj on 2026-12-07. Fixed list of ideas, every result reported, each change checked out of sample (first half vs second half of 2026, and 2021–2025 with the hindsight caveat). Both universes (all stocks and the 20 durable earners). Output: `RESULTS-R4.md`.

| # | Item | Status | Notes |
|---|---|---|---|
| R4.1 | Idea list + test harness | ✅ | 13 ideas + neighbours fixed in `r4.ts` before running; earnings idea skipped (no free earnings history). `r4-events.ts` builds A events 2021–2026 (2026 matches R2 64/64); baseline reproduced ($148,711, DD 24.4%). |
| R4.2 | Runs + robustness checks | ✅ | 12 of 13 fail out of sample (H1/H2 + 2021–2025, both universes). Only S2 volatility-scaled sizing passes: U-all Sharpe better in 6/7 slices, 2026 +66% / DD 16%; neutral on durable (4-3), worse in strong years. Random test: baseline 2026 at the 96th percentile, but at the 40th–55th in 2022/2024/2025. |
| R4.3 | Recommendation | ✅ | `RESULTS-R4.md`. Nothing strongly robust; S2 is a risk reducer, not a return booster (optional). Signal edge over random entries is inconsistent across years. |

## Research R5 — results by cash-flow type, 2021–2026

Asked by Raj on 2026-12-07. Groups = `tier` in `reports/earners-vs-borrowers-v2-2026-11-19.json` (Durable earner 20, Earner leveraged 16, Earner peak-cycle 10, Stretched 7, Borrower debt-funded 5, Borrower pre-profit 13, Special 13, Not screened 10). Per group and per year (fresh $100k each year): (S0) equal-weight buy and hold; (S1) hold every stock with a 20% trailing stop and buy back on a new 20-day closing high (no signal); (S2) A1 + 20% trail; (S3) B2 + 20% trail; (S4) the same rotation with random entries (median of 200 runs). Output: `RESULTS-R5.md`. Caveat: tiers use Nov 2026 data (hindsight); groups of 5–7 stocks are noisy.

| # | Item | Status | Notes |
|---|---|---|---|
| R5.1 | Runs per group × year | ✅ | `r5-events.ts` (A+B events 2021–2026; 2026 matches 87/87) + `r5.ts`, 8 groups × 6 years × S0–S4 (200 random runs each). TCEHY dropped. |
| R5.2 | Summary + observations | ✅ | `RESULTS-R5.md`. Buy and hold has the best average return in every group. The signal beats random only in Durable earners (S2 32%/yr, DD 23%, 80th pct vs random; S0 34%/yr, DD 34%); other groups 41st–67th pct = no edge. Trail-only S1 costs return everywhere. |
| R6 | Continuous account 2021–2026, A1 + trail 20%, 20 Durable earners | ✅ | `RESULTS-R6.md` (`r6.ts`). $100k → $706.8k (CAGR 39.2%, DD 26.1%, Sharpe 1.39) vs buy and hold of the 20 $459.6k (29.4%, DD 36.8%, 0.98), QQQ $219k. Random entries: 99.6th pct (end value). Without ARM/TER/ANET still ~$506k. Hindsight: the 20 are today's Nov-2026 picks. |

## Research R7 — walk-forward test of "A1 + 20% trail on durable earners", from 2026

Asked by Raj on 2026-12-07. Goal: prove the rules fit without hindsight. (1) Durable-earner list rebuilt point-in-time from cash-flow reports public at the start of each test year (all map stocks screened). (2) A small settings grid declared in advance, chosen each quarter on the prior 3 years only (Sharpe), frozen, then traded on the next quarter. Continuous account. Main test: 2026 (4 quarters). Extra test years with the same method: 2024, 2025. Compared with the frozen R6 rules, buy and hold of the point-in-time list, QQQ, SPY. Output: `RESULTS-R7.md`.

| # | Item | Status | Notes |
|---|---|---|---|
| R7.1 | Point-in-time durable list per test year | ✅ | `r7-fetch.ts` + `r7-universe.ts`: app's `screenCompany` on EDGAR facts filed before Jan 1 (real filing dates). Reproduces today's 20 exactly. 2024: 20, 2025: 19, 2026: 21 stocks; 4–5 differ from today's 20 each year (ARM, AVGO, AMD, PWR not durable on Jan 1 2026). |
| R7.2 | Walk-forward runs (2026 main; 2024, 2025 extra) | ✅ | `r7.ts`, 36-setting grid, chosen quarterly on the prior 3 years. Signal A chosen 11/12 quarters; trail/slots/rotation change almost every quarter (flat grid). 2026: −4.5% (DD 14%) vs BH point-in-time +6.6% (DD 32%), QQQ +7.1%. 2024→2026: +121% (DD 24%, Sharpe 1.25) vs BH +115% (DD 32%, 0.95), QQQ +65%. |
| R7.3 | Report + verdict | ✅ | `RESULTS-R7.md`. Without hindsight, 2026 lost to buy and hold and QQQ (61st pct vs random); 2024–2026 ≈ buy-and-hold return with lower drawdown (98th pct). Hindsight (today's list) was worth ~35 pts in 2026, ~57 pts over 2024–2026; nearly all from the stock list, not the settings. |
| R8 | Forward test of fixes (idle-cash core, top-5 strength, training window) | ✅ | `RESULTS-R8.md` (`r8.ts`). F1 (frozen rule + idle cash in an equal-weight core of the PIT list) fixes the 2026 cash drag: 2026 +8.6% (BH +6.6%, QQQ +7.1%); 2024–2026 +179% DD 29% Sharpe 1.33 vs BH +115% DD 32% 0.95. Top-5 strength (F3/F4) rejected (DD 49–53%). Training window 1/3/5 yrs changes nothing reliable. Recommend paper-trading F1. |
| R9 | Profit withdrawal on F1 (2024–2026 continuous) | ✅ | `RESULTS-R9.md` (`r9.ts`). Compound $279k (worst $ loss $59k); withdraw yearly $229k total ($93k banked, worst $ loss $30k, wealth DD 21%); quarterly/monthly worse ($203–209k, accounts end < $100k). Refill never triggered. |
| R10 | F1 with $10k, fractional vs whole shares | ✅ | `RESULTS-R10.md` (`r10.ts`). Fractional = exactly 1/10 of R9 (verified). Whole shares: compound $27,567 vs $27,932 (−1.3%), yearly withdrawal $22,656 vs $22,862 (−0.9%); 0 signals skipped; core holds 7–9% cash because small per-stock targets buy 0 shares. |

## Build B1 — "Durable rotation" paper bot (rule F1) + tab view

Asked by Raj on 2026-12-07. Alpaca paper account **PA3F7LBCR** ($10,000, empty; same keys as the app/Trade Desk → no manual trades there). Rule F1 with yearly profit-taking above $10,000 (R9/R10). Runs as a Vercel Cron job once a day after the close; orders fill at the next open. Modes: `off` / `dry-run` (code default) / `paper`. **Raj: deploy directly in `paper` mode (no test-mode day).** 2026-12-07: lead set Vercel production env `CRON_SECRET` (random, not stored anywhere else), `DURABLE_BOT_MODE=paper`, `DURABLE_ALPACA_ACCOUNT=PA3F7LBCR`. Prod Alpaca keys are "Sensitive" and cannot be read back, so the bot checks the account number on every run and refuses to trade on a mismatch. Lead decisions: decisions on the close, market day orders queued for the next open, fractional shares, today's 20 durable earners in a config file with a review date (Feb–Mar each year), state in the KV store, idempotent per session.

| # | Item | Status | Notes |
|---|---|---|---|
| B1.1 | Port the A-signal event generator to `src/lib/durable/` + parity with `data/events-ab-2021-2026.json` | ✅ | `src/lib/durable/events.ts` (every bar checked as a sweep, earliest sweep wins per displacement bar; shares `prepareSweep`/`displacementCheck` with the engine). All 115 A events of today's 20 stocks 2021–2026 match bit for bit (fixture `tests/fixtures/durable-*.json*`). A signal on the last bar is kept with the next trading day as entry. |
| B1.2 | Pure F1 strategy step (state in → orders out) + parity with R10 Q1 ($22,862) | ✅ | `strategy.ts`: `planSession` (close step → open step → one net order per stock), `applyFills`, `simulate`. PIT lists 2024-01-02 → 2026-12-04, $10k: Q1 **$22,862.24** (account $13,586.01 + banked $9,276.24) and Q0 **$27,931.78**, to the cent. `config.ts`: today's 20, `listReviewDue` 2027-02-15. |
| B1.3 | Alpaca execution + KV state + cron route (auth, holidays, idempotent, modes) | ✅ | `alpacaExec.ts`, `run.ts`, `service.ts`, `cronAuth.ts`; `GET /api/cron/durable` (Bearer CRON_SECRET, public in `proxy.ts`), `GET /api/durable` (admin); `vercel.json` cron `30 22 * * 1-5`. Guards: paper URL only, account number = `DURABLE_ALPACA_ACCOUNT` (missing → refuse), persistent KV only, KV lock, sell ≤ bot and account shares, client ids `dr-<session>-<sym>-<side>`. Fills read back on the next run (open order → wait). Separate KV records per mode. |
| B1.4 | "Durable rotation" view in the Sweep Setups tab | ✅ | `src/components/sweep/DurableView.tsx`, admin-only switch "Stocks / Durable rotation" in the tab head. Mode, account number + check, account, banked, positions with stop, orders, signals, list holding, list + review date, run history. Not checked in a browser yet. |
| B1.5 | Tests, build, dry-run on real data | ✅ | `tests/durable.test.ts` (16 tests). 260/260 pass, tsc clean, eslint clean on src/tests, build passes (`tsconfig` now excludes the git-ignored `research/`). Local dry run for Dec 4, 2026: no signals; 20 core buys of $500.00 each for the Dec 7 open; nothing sent. |

**Deployed 2026-12-07 23:02 UTC** — commit `ca0c8d0` (pushed), `vercel deploy --prod` → aiprobe.vannmex.com. 260/260 tests, clean build. Live checks: `/api/cron/durable` 401 without/with a wrong bearer; `/api/durable` 401 anonymous; `vercel crons ls` shows `/api/cron/durable  30 22 * * 1-5`. The Dec 7 run time had passed at deploy; first scheduled run = Tue Dec 8 after the close (orders fill Wed Dec 9 open) unless Raj presses "Run" in Vercel → Settings → Cron Jobs.

## Open questions for Raj (from the spec)

Universe beyond the map · paid data for delisted symbols · paper broker link · alert channel · account size and caps · skip setups across earnings · paper-trade shorts or log only · where the daily run lives.

## Log

- 2026-12-07 — Plan written, branch created, spec copied to docs/. Reference files `msft-sweep/*` are not on this machine; parity uses the spec's tables.
- 2026-12-07 — Wave 1 launched: Agent A (engine) and Agent B (data) in parallel.
- 2026-12-07 — Agent B done. SIP feed works. History starts 2016-01-04, so the in-sample block is **2016–2020** (not 2014–2020). 93 of 94 symbols pass the data checks (TCEHY is OTC: no data). MSFT prices match the spec exactly. MSFT volume is ~0.5% above the spec's reference; no named spec case is that close to the threshold. 193/193 tests pass.
- 2026-12-07 — A.1 contract is ready, so Wave 2 starts early, in parallel with the rest of Agent A: Agent C (reports + API + tab key) and Agent D (UI). C writes `apiTypes.ts` first for D.
- 2026-12-07 — Agent A done. 221/221 tests pass. MSFT: all 6 spec trades match to the cent and to 0.01 R; the June long, Nov failed long and Nov short walkthroughs match; the Dec 4 state matches. **Known difference:** one extra short (2020-03-03, −0.37R). Its displacement volume is 1.508× average on SIP data, just over the 1.5× rule, because SIP volume is ~0.5% above the spec's source data. Lead decision: keep the default of 1.5 (no tuning on MSFT). The spec's "14 displacements" is a per-day count; the engine counts setups (11). Notes passed to C and D.
- 2026-12-07 — Agent C done. 240/240 tests pass. Pooled (91 symbols, costs ×1): long 294 trades, avg +0.09R, PF 1.35, but random entry gives +0.08R (58th pct) → **no proven edge**; short 302 trades, avg −0.07R, PF 0.81. Portfolio $100k → $102.7k (CAGR 0.3%, max DD 5.4%) vs equal-weight buy and hold CAGR 26%. **Follow-ups for Wave 3:** (1) NBIS/OWL/SMCI/CORZ keep flat zero-volume stretches inside history (ATR ≈ 0) — the data checks must cut these; (2) an admin's saved tab matrix will not include `sweep` until the admin ticks it; (3) pre-existing lint error in `research/trading-backtests/inj.js` (not ours).
- 2026-12-07 — Follow-up (1) done by Agent B: flat and repeated bars now cut history anywhere (ASX, OKLO, CIFR start later; NBIS/OWL/SMCI/CORZ were already clean — C saw old cached bars). Cache keys bumped (bars v2, list/pooled v3). MSFT unchanged. 242/242 tests pass.
- 2026-12-07 — Agent D done: tab live against the real API, 1200/380 px, light/dark, no page overflow. Lead review of screenshots: list view good; at 380 px the backtest tables are cramped (labels wrap word by word) and the chart is small. Wave 3 launched in parallel: Agent E (V.1–V.4 + independent code review, lib/api only) and Agent F (V.5–V.6: phone layout polish + ASD-STE100 text review, UI files only).
- 2026-12-07 — Agent F done: phone tables stacked, chart taller with labels de-collided, InfoTip `floating` mode (opt-in, other tabs unchanged), one plain explanation per term in `sweep/terms.ts`. 37 server-side strings need STE rewrites → queued to Agent E after its code review (lead kept the MSFT headline as the spec test expects).
- 2026-12-07 — Agent E review done. MSFT parity confirmed twice (independent Python version + TS engine; 12 more symbols cross-checked, ~95 trades agree). Full look-ahead truncation check: 0 differences. **Bug fixed:** `loadSweepBars` returned uncut bars, so B's history cut never reached the engine (regression test added). New pooled: long 288 trades avg +0.08R (random entry +0.085R) · short 290 avg −0.07R · portfolio $100k → $101.8k. Verdict unchanged: no edge. 243/243 tests, tsc clean, build passes. Lead decision: one failed Alpaca batch marks only its symbols as DATA_ERROR and is not cached long. Queued to E with the STE rewrites.
- 2026-12-07 — **Lead sign-off.** All rows ✅. Lead re-ran `npm test` (244/244 pass) and `tsc --noEmit` (clean). Not committed; waiting for Raj. Remaining for Raj: the open questions above, ticking `sweep` for members in the admin matrix after deploy, and clearing `.next/` before the next build (duplicate " 2" files from parallel builds).
- 2026-12-07 — **Deployed.** Commit `0c7b37a` on `feat/sweep-setups` (pushed). Clean local `npm run build` passed. `vercel deploy --prod` → `dpl_528U6cwa9THPYYP3ibEoPftPuWHj`, Ready, aliased to aiprobe.vannmex.com. Live check: `/api/sweep` answers 401 "Not signed in." to anonymous calls (the route is live and guarded). A signed-in check is still needed: the production admin password exists only in Vercel. `main` is still behind: this branch sits on `feat/rbac-auth`, which was deployed by CLI but never merged.
- 2026-12-07 — Agent C done. Pooled (91 symbols, costs ×1): long 294 trades, avg +0.09 R, PF 1.35, 90% CI +0.02 to +0.16 R, but random entry averages +0.08 R (real sits at the 58th percentile). Short 302 trades, avg −0.07 R, PF 0.81. Portfolio $100,000 → $102,727 (CAGR 0.27%, max DD 5.4%) vs equal-weight buy and hold $980,378. Verdict: no edge shown.
- 2026-12-07 — Agent F done (V.5, V.6): phone layout (stacked long/short tables, list columns trimmed under 480 px, taller chart with non-overlapping labels, floating InfoTip that no scroll box clips) and ASD-STE100 pass on all UI strings. tsc and eslint clean on the UI files. Server-side strings that need STE rewrites go to the lead for routing.
- 2026-12-07 — Agent E done (V.1–V.4 + code review). MSFT parity, the walkthroughs and the Dec 4 state are confirmed by a separate Python rewrite of the spec and by live `getSweepSymbol("MSFT")`. A look-ahead check on every cut date (MSFT 2,250 cuts; NVDA, TSLA, AMD, PLTR, SMCI every 2nd bar) finds 0 differences in trades, exits or SIGNAL states. **1 bug fixed:** `loadSweepBars` checked the bars but then returned the uncut bars, so the history cut from B.3 never reached the engine (`data.ts`). The fix returns `res.bars`. Regression test added in `tests/sweepData.test.ts`. List/pooled cache keys bumped to v4. New pooled numbers (costs ×1): long 288 trades, avg +0.08 R, CI +0.01 to +0.15, random entry +0.085 (49th pct). Short 290 trades, avg −0.07 R. Portfolio $100,000 → $101,804. Verdict unchanged: no edge. 91 symbols run; CBRS and SPCX have too little history, and TCEHY has no data. 243/243 tests pass. tsc clean, build passes.
- 2026-12-07 — Agent E follow-ups. (1) The lead's ASD-STE100 rewrites are in the server strings (`snapshot.ts`, `report.ts`, `portfolio.ts`, `service.ts`, `data.ts`). The step 3 title is now "Hold". The step-0 headline is not changed. The tests that check these strings are updated. (2) A failed Alpaca batch no longer breaks the whole list. Only that batch's symbols become DATA_ERROR ("The price data did not load. Try again later."). Nothing is cached for them. A list or pooled result with such a failure is cached for 2 minutes only (`loadFailures`, `DEGRADED_TTL_MS`). If every symbol fails, the error is thrown as before (500). There is a test with a stub provider that fails one batch. List/pooled cache keys are now v5. 244/244 tests pass. tsc is clean, the build passes, and MSFT parity is unchanged.
- 2026-12-07 — R8 done: F1 (frozen A1 + 20% trail, idle cash in PIT-list core) recommended for paper trading; expected +9% to +50%/yr, max DD 12–34%. Momentum top-5 and re-tuning rejected. See `research/trading-backtests/sweep-rotation/RESULTS-R8.md`.
- 2026-12-07 — R9 done: yearly profit withdrawal on F1 keeps $93k safe, halves the worst $ loss ($59k → $30k) for ~$50k less end wealth; quarterly/monthly withdrawals only cost more. See `research/trading-backtests/sweep-rotation/RESULTS-R9.md`.
- 2026-12-07 — R10 done: whole shares cost ~1% of end wealth at $10k (no skipped signals; core cash drag 7–9%). Fractional (Alpaca $1 min) is the cleaner way to run F1.
- 2026-12-07 — B1 built (not committed, not deployed). Events and F1 parity exact. Paper mode ready for first deploy; env: CRON_SECRET, DURABLE_BOT_MODE=paper, DURABLE_ALPACA_ACCOUNT=PA3F7LBCR.
