# MTF Liquidity Sweep (V1.1) — status tracker

Spec: **[docs/MTF_SWEEP_STRATEGY_SPEC_V1.5.md](docs/MTF_SWEEP_STRATEGY_SPEC_V1.5.md)** (current, 2026-12-08) · old: [V1.2](docs/MTF_SWEEP_STRATEGY_SPEC_V1.2.md), [V1.1](docs/MTF_SWEEP_STRATEGY_SPEC_V1.1.md) · Engine contract: [research/mtf-sweep/ENGINE_CONTRACT.md](research/mtf-sweep/ENGINE_CONTRACT.md)
Worktree: `../ai-industry-map-mtf-sweep` · Branch: `feat/mtf-sweep-backtest` (from `feat/sweep-setups` @ ca0c8d0)
Work folder: `research/mtf-sweep/` (git-ignored, Python) · Lead: orchestrator (does not write code). No commits.

Legend: ⬜ not started · 🟡 in progress · ✅ done · ❌ blocked (add a note)

## Decisions (lead)

| # | Decision | Why |
|---|---|---|
| D1 | Test only. Do not connect this work to the app (no tab, no API, no cron). | User request. |
| D2 | Separate worktree and branch. Do not commit. | User request. |
| D3 | Universe = the static 21 symbols in spec §2 for now. Dynamic selection is a later phase (P5). | User request. |
| D4 | Skip FinBERT / Ollama for v1 unless the assessment shows a real need. C-01/C-02 use SEC EDGAR + existing earnings data. | User request. Ollama (llama3.2) is installed, but its server is not running. |
| D5 | Python in `research/mtf-sweep/` with its own venv. Read the existing data cache read-only at `/Users/Rajz/Documents/My_Codebase/ai-industry-map/research/trading-backtests/data/`. | Spec §6 stack is Python. Reuse ~1 GB of cached bars. |
| D6 | Text for the user follows ASD-STE100. | Standing user preference. |
| D7 | Spec V1.2 replaces V1.1. Conflicting V1.2 values become engine parameters; the default is in the Q table; the other value runs as a sensitivity test. | V1.2 has merge leftovers (two values in one cell). |
| D10 | Spec V1.5 replaces V1.2. It settles Q6 (stop cap 0.80%), Q7 (30% / 90%), Q8 (15 bars), Q9 (Track 3 stop = pullback low), Q13 (rising only), Q16 (C-02 deferred, not in backtest). Risk now 0.20% Green / 0.10% Yellow. | User spec. |
| D11 | Two-stage validation (V1.5 §5.3): Stage 1 = SIP 2016–2026; Stage 2 = IEX 2020–2026 re-run of Run 00. Needs an IEX 5-min store (1.C). | Spec. |
| D12 | Dividend adjustment (V1.5 §5.1): per-session back-adjust factor applied to daily and 5-min prices alike; volume unchanged. | Spec; keeps daily levels and intraday prices on one scale. |
| D13 | Lead defaults for gaps V1.5 leaves open are params in ENGINE_CONTRACT.md. Spec open Q1–Q4 sent to the user; Stage 1 runs only after answers. | Spec says no value is assumed. |
| D14 | User answers to spec V1.5 open Q1–Q4 (2026-12-08): Track 2 levels independent; VWAP level frozen at breach bar; runner = 20-day high clamped to +2.5R…+3.5R (none → +2.5R); slippage $0.02 A+NVDA / $0.03 AVGO AMD ARM QCOM MRVL / $0.05 MPWR + C + D. Q5 (earnings source) = store/ref/c01_earnings. | All match ENGINE_CONTRACT defaults. Stage 1 unblocked. |
| D15 | All per-share $ amounts use the as-traded scale: slippage tiers, $0.0035 clearing, TAF, X-03 breakeven +$0.02, D-04 spread proxy. Shares = whole as-traded shares. Signals stay on adjusted prices; convert with per-session factor f = raw/adjusted. | User fix: adjusted 2016 NVDA is ≈1/40 of the traded price, so a flat $/share overcharged old trades ≈40×. |
| D16 | G's detail choices accepted: SMA200[D−6] warm-up; equal-low cluster = min level, highest qualifying pool used; daily displacement stats through the day before; gap filter Track 3 only; no resistance → filter off. | Consistent with spec and contract. |
| D17 | Track 3 sweep for Run 00 = as written (Track 2 depth band 0.15–0.75×ATR_14D, sweep on displacement day or day before): 72 sessions / 10 y. Sensitivity T3-wide: `t3_sweep_band=False`, `t3_sweep_lag_max=2` (211 sessions). User to confirm. | Spec §3.3 gives no depth band for Track 3. |
| D18 | Ablation Runs 04–06: `route_enabled_only=False` — a symbol keeps its normal L-02 track; if that track is off, the symbol is dropped (no re-routing). | Each single-track run is then the same setups as in Run 00, so the edge per track is isolated. |
| D19 | Stage 1 as written is complete: no run reaches 30 trades, so no expectancy claim is possible. Strategy thresholds go back to the user; the lead does not tune them. | Avoid fitting rules to history. |
| D9 | TT 2020-03-02 spin-off (Ingersoll Rand): adjust prices by 1000:1289, not volume. | Share count did not change; removes a fake −22% gap. |
| D8 | Feed parity (V1.2 §5.1): backtest = SIP bars with SIP-own 20-bar volume average; paper test = IEX bars with IEX-own average. Only ratios, never raw share counts. | Spec V1.2. Closes Q1. |

## Phase 0 — Data readiness assessment (parallel)

| # | Item | Agent | Status | Notes |
|---|---|---|---|---|
| 0.A | Local cache inventory: 5-min, daily, hourly, ETF bars for the 21 + QQQ/IEF; date range, feed, adjustment, gaps | A | ✅ | [A_local_cache.md](research/mtf-sweep/assessment/A_local_cache.md). 5-min = IEX, split-adjusted, 2021-01-04→2026-11-02 (5.8 y, not 10). IEX = 1.6–5.5% of real volume; EME/MPWR/CMI/PWR bars thin (49–82% present). IEX lows wrong for S-01/X-01 on 35–60% of days for mid names. QQQ 5-min yes; IEF/SPY 5-min no. SIP daily 2016+ for all 21 in `sweep-rotation/data/universe.json`. VIX/VIX3M FRED 2020+ only. No N225/KS11/JPY. No quotes. Fix: refetch 5-min with feed=sip from 2016. |
| 0.B | External market data probe: Alpaca SIP 5-min depth (10 y?), quotes for spread (D-04), VIX/VIX3M, N225, KS11, USD/JPY, macro event calendar (FOMC/CPI/PPI/NFP/PCE), half-days | B | ✅ | [B_external_market.md](research/mtf-sweep/assessment/B_external_market.md). Alpaca SIP 5-min from 2016-01-04 (ARM 2023-09-14), ~9M bars / ~1,000 req / ~240 MB parquet. Pull `adjustment=raw` + split factors locally (adjusted intraday prices are rounded). Reindex to full 5-min grid; cut half-days at calendar.ts close. Quotes: free but bulk not feasible → spread proxy. VIX/VIX3M: CBOE CSV (D−1 close). N225/KS11 same-day close OK. USD/JPY 08:45 ET: Dukascopy ticks (free, 2016+). Events: Fed pages + hand CSV; only FOMC 14:00 falls in the entry window. Venv at `research/mtf-sweep/.venv`. |
| 0.C | Catalyst data: earnings dates + time (C-01), 8-K items history (C-02), news; need for FinBERT/LLM | C | ✅ | [C_catalyst.md](research/mtf-sweep/assessment/C_catalyst.md). Fresh keyless EDGAR pull 2016-01→2026-11 for 20 US filers (AVGO/MRVL need old CIKs; ARM files 6-K → C-01 from Alpha Vantage, no C-02). 8-K 2.02 = earnings time, matches AV 43/43. C-01 ±24h blocks 3.1% of symbol-days. C-02 as written blocks 6.2% (5.02 alone 4.5%); shock-only {2.04,4.01,4.02} ≈0.4%. Finnhub/FMP free: no history. Alpaca news now starts 2026-04-29 → back up the cached Benzinga news (2020-12→2026-10). FinBERT/Ollama not needed for backtest. To fetch: AV earnings for 14 symbols, EDGAR refresh. |
| 0.D | Lead synthesis: rule → data → source → gap matrix; go / no-go per rule | Lead | ✅ | See "Data matrix" below. |

## Data matrix (0.D)

| Rule | Data | Source | Status | Test plan |
|---|---|---|---|---|
| M-01 VIX/VIX3M | daily closes 2016+ | CBOE CSV | new fetch | Use D−1 close ratio (no free pre-market history). |
| M-02 Asia + yen | N225, KS11 daily; USD/JPY 08:45 ET | yfinance; Dukascopy ticks | new fetch | Same-day Asia close; JPY = 08:45 D vs 17:00 D−1. |
| M-03 blackout | FOMC decisions + minutes; CPI/PPI/NFP/PCE; half-days | federalreserve.gov + hand CSV; calendar.ts | new CSV | Only 14:00 FOMC events hit the entry window. Half-days blocked. |
| C-01 earnings | release time 2016+ | EDGAR 8-K 2.02 (done) + Alpha Vantage (ARM, fallback) | mostly done | ±24 h; unscheduled pre-announcement = after half only. |
| C-02 filings | 8-K items 2016+ | EDGAR (done) | done | Two variants: spec list vs shock-only {2.04,4.01,4.02}. |
| C-02 news/FinBERT | headlines 2016+ | none before 2020-12 | ❌ backtest | Forward test only. No LLM in v1. |
| L/S/D/X (5-min) | SIP 5-min OHLCV 2016+ (21 + QQQ/IEF/SPY) | Alpaca SIP | new fetch | IEX cache not used (volume 2–5%, wrong lows). |
| Daily pools, ATR, SMA200 | SIP daily 2016+ | Alpaca SIP (cached in sweep-rotation) | done | Warm-up: first trade ≈ 2016-10 (SMA200). |
| R-01 QQQ/IEF | 5-min SIP | Alpaca SIP | new fetch | — |
| D-03 breadth | 21 symbols same bar | from 5-min grid | derived | Missing bar = "not up". ARM absent before 2023-09 → breadth out of 20 (threshold scaled 13/21). |
| D-04 spread | quotes | proxy bps per bucket | model | Costs ×1/×2/×4; spot-check real quotes at trigger bars. |
| E-01 fill | 15-s marketable limit | model on 5-min | model | See open question Q4. |

## Open questions (user)

| # | Question | Lead default (used unless user changes it) |
|---|---|---|
| ~~Q1~~ | ✅ Closed by V1.2 §5.1 (D8). Forward test volume: free live feed is IEX only (2–5% of volume). SIP-calibrated volume rules may not transfer. | Backtest on SIP. Forward test: compute volume ratios on IEX vs its own 20-bar average, and log SIP (15-min delayed) values after the fact to compare. |
| ~~Q2~~ | ✅ Closed by V1.2 (same reading). M-02 logic: "(N225 < −1.5% OR KOSPI < −1.5%) AND USD/JPY < −0.8%"? | Yes, this reading. |
| Q3 | R-01 IEF "intraday decline" base: prior close or today's open? | Today's 09:30 open. |
| Q4 | E-01 fill on 5-min bars. | Fill at next bar open if ≤ trigger close + 0.05×ATR, else no trade. |
| Q5 | Thin names (EME, MPWR, CMI, PWR): keep? | Keep; report per-bucket results separately. |
| Q6 | V1.2 D-04 max stop: table cell says "0.80%1.00%", timeline says 0.80%. | 0.80%. Sensitivity: 1.00%. |
| Q7 | V1.2 X-02 notional cap: 30% / 90% gross (timeline, text) or 25% / 75% (table end). | 30% / 90%. Sensitivity: 25% / 75%. |
| Q8 | V1.2 X-04 time stop: 12 bars (table) or 15 bars (timeline). | 12 bars (60 min). Sensitivity: 15. |
| Q9 | **Track 3 stop conflict.** X-01 stop = min(pullback low, displacement-day low) − 0.25×ATR5m. A displacement day closes in its top 25% with range ≥1.5×ATR_D, so its low sits ≥1.1×ATR_D (≈2–4%) below the close. D-04 rejects stops >0.8%. Track 3 will almost never trade. | Run as written (count rejects). Variant T3-b: stop = pullback low − 0.25×ATR5m only. |
| Q10 | **Sizing is always clipped.** 0.5% risk needs ≥62% notional at a 0.8% stop; the cap is 30%, so real risk ≤0.24% (typical ≈0.15%). Yellow (0.25%) is clipped too, so Green and Yellow get almost the same size. | Follow V1.2: size = min(risk, cap); R = actual risked $. Report real risk per trade. |
| Q11 | Runner target "trailing 10 to 20 sessions": which window? None above entry → ? | Highest high T-1…T-20 above entry. None → runner exits at +2.5R. |
| Q12 | Gap filter: price above 20-day high and both SMAs → no resistance above. | No resistance → filter does not apply. |
| Q13 | Pool "flat/rising 200 SMA": "flat" is not defined (V1.2 defines only rising). | Use rising only (SMA200[t-1] > SMA200[t-6]). |
| Q15 | C-01 window: ±24 h (also blocks the reaction day) or only 24 h before? | ±24 h. Sensitivity: before only. |
| Q16 | C-02 shock-only variant blocks 0.07% (8 filings / 11 y) → almost no effect. | Keep spec list as default; shock-only only as a sensitivity. |
| Q17 | M-03 has no effect on 08:30 prints (CPI/PPI/NFP/PCE): blackout ends 09:00. Add a separate rule for those days? | No extra rule (spec as written). Report results on those days separately. |
| Q18 | D-04 spread proxy: lead default 2× slippage tier is 2–5× too wide. Replace with real per-symbol spreads sampled from Alpaca historical quotes (a few bars per symbol per month) or a 1-tick ($0.01) proxy for liquid names. | Sample real quotes (lead recommendation). |
| Q19 | Spec thresholds that block trading: L-01 min() level, S-01 0.60 ATR, D-01 1.4 ATR body, D-04 0.80% stop cap. D-01 and the stop cap conflict. | User decides the next spec version. |
| Q14 | Track 3 "within 1–2 sessions post-sweep": must the sweep and displacement be the same day? | Sweep on the displacement day or the day before. |

## Phase 1 — Data staging (parallel)
| # | Item | Agent | Status | Notes |
|---|---|---|---|---|
| 1.A | Bars: SIP 5-min raw 2016-01-04→last session for 21 + QQQ/IEF/SPY; split factors applied locally; reindexed RTH grid; daily SIP (+ IEF); parquet store + data checks | E | ✅ | [store/MANIFEST.md](research/mtf-sweep/store/MANIFEST.md), [CHECKS.md](research/mtf-sweep/store/CHECKS.md). SIP 5-min raw 2016-01-04→2026-12-07, 24 symbols, 304 MB, full RTH grid (78 / 42 on half-days), `has_trade` flag, `close_ffill` for breadth. Splits applied locally (7 splits match). Daily SIP 2016+ incl. IEF. 0 missing sessions. MPWR/EME: 97–98% bars present. RTH volume = 68–92% of daily (closing auction is in the 16:00 bar) → `session_volume.parquet`. Re-run: `.venv/bin/python -m data_pipeline.fetch_bars --workers 4` → `build_store` → `checks` (~18 min full). |
| 1.B | Macro + catalyst tables: CBOE VIX/VIX3M, N225/KS11, Dukascopy USD/JPY 08:45 ET, FOMC/CPI/PPI/NFP/PCE CSV 2016–2026, EDGAR refresh + AV earnings (ARM + fallback), news cache backup | F | ✅ | [store/ref/MANIFEST.md](research/mtf-sweep/store/ref/MANIFEST.md). M-01 2,749 sessions (CBOE D−1; red 7.6%, yellow 12.4%). M-02 fires 37 days (1.35%); USD/JPY from HistData 1-min (NY time with DST, verified vs Dukascopy) + Dukascopy gaps; 2026-12-08 Asia row empty → re-run `m02_asia_fx.py`. M-03 662 events (Fed pages, BLS via Wayback, BEA); 6.6% of sessions have an in-window blackout (mostly FOMC); 22 half-days. C-01 912 releases (8-K 2.02; AV time for EME/TER late 8-Ks; 17 unscheduled = post-only block) → 3.22% symbol-days. C-02 2,400 filings: spec list 6.29%, shock-only 0.07% (8 filings). ARM no C-02 (6-K). News backup 93 files, SHA-1 verified. |
| 1.C | IEX 5-min store (Stage 2) + dividend factor table | E | ✅ | `store/m5_iex/` 143 MB. **IEX starts 2020-07-27** (not 2020-01-02) → Stage 2 = 2020-07-27→2026-12-07, 1,600 sessions. No-data sessions: 2025-03-10 (all), 2024-12-23 (partial), 2021-10-25 (ANET TEL PWR TT CMI). IEX bars with a trade (2024 Q1): liquid 100%; LRCX 66%, MPWR 49%, EME 43%. IEX/SIP volume 0.6–8% per bar. IEX low is higher than SIP low on 21–60% of bars for mid names → IEX will miss sweeps. `store/div_factors.parquet` (clean step function, within 0.08% of Alpaca; TT 2016–19 and 8 late-2026 ex-dates inferred; SPY early-2016 off ~0.5%). |

**Phase 1 result:** 1.A and 1.B done (2026-12-08). 1.C added for V1.5 Stage 2.


## Phase 2 — Engine (V1.5, parallel, contract = ENGINE_CONTRACT.md)
| # | Item | Agent | Status | Notes |
|---|---|---|---|---|
| 2.G | params, data loaders, daily context (pools, tracks, displacement, resistance, runner), intraday features (ATR5m, VWAP, ORL, vol SMA, breadth, R-01), gates (M-01/02/03, C-01) + tests | G | ✅ | 29 tests (83 total with H) pass. Load 24 symbols 2016–2026: 8.8 s cold / 1.5 s cached. `price_factor()` added (NVDA 40 in 2016, AVGO 10). Trading starts ≈2016-10-18 (SMA200[D−6] needed). Per year: Track 1 pool on 175–252 sessions; Track 2 eligible 3–23 days (MSFT/NVDA); **Track 3: 36 displacement days in 10 y across 21 symbols → 72 symbol-sessions** (see D17). Breadth ≥13 on 29–40% of bars; R-01 passes 68–84% of bars. |
| 2.H | Track 1/2/3 signal state machines, E-01 fill, D-04, sizing X-02, caps, exits X-01/03/04/05, costs, run_backtest + funnel + tests | H | ✅ | 54 tests (83 total) pass. CLI `python -m engine.run` (--feed iex, --tracks, --preset t3wide, --no-vix, --no-breadth). Full 2016–2026 run 8.2 s. **Spec as written: 62 triggers, 1 trade in 10 years** (LRCX 2021-06-17, +0.21R). 2024: Track 1 649 sweeps → 374 reclaims → 5 triggers → 0 trades. Binding rules: S-01 max 0.60×ATR (1,233 rejects/2024), D-01 body ≥1.4×ATR (1.8% of bars pass), D-03 volume. H choices logged in params.py "H fields" (corr lock = one per bar, BE stop from next bar, T1 VWAP prior bar, time stop at bar-15 close, re-arm after cancel). |

## Phase 2b — Verification + binding-rule diagnosis (before any result is reported as fact)
| # | Item | Agent | Status | Notes |
|---|---|---|---|---|
| 2b.V | Independent audit: engine vs spec (bugs), hand-check sample setups, Run 00–06 as written, one-rule-at-a-time relaxation table (diagnosis, not tuning) | V | ✅ | [runs/audit/AUDIT.md](research/mtf-sweep/runs/audit/AUDIT.md). **1 trade in 10 y is genuine** (independent tracer matches funnel exactly; 8 setups + LRCX trade hand-checked). 4 interpretation issues, none removes trades. Binding: L-01 min() picks pool 5.8% below ORL (68.7% of sessions); S-01 48% of breaches >0.60 ATR; D-01 passes on 1.9% of bars, kills 92% of reclaims; D-04 stop cap: median trigger stop 1.04%, 69% > 0.80% (D-01 forces stop ≥≈1.65 ATR). Spread proxy (lead default 2× slippage) is 2–5× real spread and rejects most bars for CSCO/TEL/TER/MRVL/ANET/AMAT → lead error, see Q18. All runs <30 trades. All 8 rules relaxed at once: 478 trades, −0.07R net, PF 0.86, DD 61R (diagnosis, not a config). 88 tests pass. |

## Phase 3 — Stage 1 ablation (Run 00, 01, 02, 04, 05, 06; Run 03 deferred) — unblocked (D14); starts after Phase 2
## Phase 3b — Stage 2 IEX parity audit (Run 00 on IEX 2020–2026)
## Phase 4 — Forward (paper) test, local only — TBD
## Phase 5 — Dynamic universe selection — later

## Log
- 2026-12-08: Worktree and tracker created. Phase 0 started (3 agents).
- 2026-12-08: Phase 0 done. All rules testable except the news part of C-02 (forward test only) and real spreads (proxy). LLM not needed. Phase 1 started (2 agents).
- 2026-12-08: Spec V1.2 received (fixes M-02 grouping, definitions, L-01 row, time stop, sizing, feed parity). New questions Q6–Q14 logged.
- 2026-12-08: User is still reviewing D-04 / X-01 / X-02 / X-04. Phase 2 on hold. Phase 1 data staging continues.
- 2026-12-08: 1.B (macro + catalyst tables) done. Q15–Q17 logged. 1.A (bars) still running.
- 2026-12-08: 1.A (bars) done. Phase 1 complete. Waiting for the next spec version before Phase 2.
- 2026-12-08: Spec V1.5 received. Phase 2 started (G, H). 1.C IEX store + dividend factors started (E). Spec open Q1–Q4 asked.
- 2026-12-08: User answered spec Q1–Q4 (all = recommended defaults). Stage 1 unblocked.
- 2026-12-08: User fix: per-share costs on as-traded prices (D15). Contract updated; G and H told.
- 2026-12-08: 1.C done. Phase 1 complete (SIP, IEX, ref tables, dividend factors).
- 2026-12-08: 2.G done. D16–D18 set. Track 3 is very rare as written (72 sessions / 10 y).
- 2026-12-08: 2.H done. Spec as written gives 1 trade in 10 years. Phase 2b audit started before reporting it as a result.
- 2026-12-08: Audit done. 1 trade / 10 y confirmed. Stage 1 as written complete (all runs <30 trades). Waiting for user on Q18 (spread proxy) and Q19 (thresholds).
- 2026-12-08: User asked to commit the needed files only. Commit 6e0294a on feat/mtf-sweep-backtest (engine, tests, pipelines, store daily/m5/m5_iex/factors/ref tables; raw, cache, news_backup stay local). Commit 4b87b68 on feat/sweep-setups (durable rotation code + data). Not pushed. Spec docs and this tracker not committed.
