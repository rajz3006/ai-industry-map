# Engine contract (lead-owned) — MTF Sweep V1.5

Spec: `docs/MTF_SWEEP_STRATEGY_SPEC_V1.5.md` (single source of truth). Tracker: `MTF_SWEEP_STATUS.md`.
If this contract and the spec disagree, the spec wins; report the conflict to the lead.
All code lives in `research/mtf-sweep/engine/` (Python, venv `research/mtf-sweep/.venv`). Every threshold is a field in one `Params` dataclass (`engine/params.py`) whose defaults equal V1.5; the lead's defaults for open questions are params too.

## Ownership
| Module | Owner | Purpose |
|---|---|---|
| `engine/params.py` | G (writes first, ~first 15 min), H may add exit/portfolio fields | all thresholds |
| `engine/data.py` | G | load store parquet (m5, daily, ref tables) |
| `engine/daily_ctx.py` | G | per symbol per session D: daily context known before D's open |
| `engine/intraday.py` | G | per-bar features, basket breadth, R-01 guard |
| `engine/gates.py` | G | M-01/M-02/M-03/C-01 per session (and per symbol) |
| `engine/signals.py` | H | Track 1/2/3 intraday state machines → candidate entries |
| `engine/portfolio.py`, `engine/exits.py`, `engine/costs.py` | H | fills, sizing, caps, exits, circuit breaker, costs |
| `engine/run.py` | H | `run_backtest(params, symbols, start, end) -> trades DataFrame, daily equity, funnel` |
| `tests/` | both | pytest, synthetic bars for each rule |

## Data inputs (read-only)
- `store/m5/{SYM}.parquet` — SIP 5-min, full RTH grid, bar-start ET, split-adjusted cols + raw cols, `has_trade`, `close_ffill`, `vwap`, `volume`. See `store/MANIFEST.md`.
- `store/daily/{SYM}.parquet` — SIP daily, split-adjusted, plus dividend-adjusted close.
- `store/ref/*.parquet` — m01_vix_regime, m02_asia_fx, m03_blackout_daily (+ m03_events.csv), c01_earnings, catalyst_daily. See `store/ref/MANIFEST.md`.
- Dividend adjustment (V1.5 §5.1): use a per-session back-adjust factor (daily adj_all close / split-adj close) applied to BOTH daily and 5-min prices for that session, so levels match across timeframes. Volume unchanged. If a factor column/table is not yet in the store, compute it in `data.py`.

## Point-in-time rules (all modules)
- Daily values for session D use bars through D−1 only.
- Intraday rolling stats used at bar t (ATR_14_5m, SMA(Volume,20)_5m) use bars up to t−1 (prior-bar values), rolling across sessions. ATR_14_5m skips every 09:30 bar. VWAP and ORL are session values up to and including bar t (ORL fixed after the 09:40 bar).
- A bar with `has_trade=False` is never a trigger, breach or reclaim bar. Breadth: a symbol with no trade on the bar counts as "not up". ARM before 2023-09-14 is not in the basket: breadth threshold = ceil(13/21 × N_active).

## Lead defaults for gaps not settled by V1.5 (all are params)
- Track 1 Daily Pool = the nearest (highest) unbreached pool level below Close[D−1] among confirmed 3-bar swing lows in T−4..T−20 (equal lows within 0.20×ATR_14D merged into one level) and SMA_200[D−1] if rising. "Unbreached" = no daily low below the level after the pivot day through D−1.
- Gap = Open[D] / Close[D−1] − 1 using the 09:30 bar open.
- Track routing priority 3 > 2 > 1 (L-02 order). Track 2 setup: daily sweep on D−1..D−3 of an active pool, depth 0.15–0.75×ATR_14D, close back above, not a displacement day. Track 3: displacement day in D−1 or D−2, with the sweep on that day or the day before.
- Track 2 levels (spec open Q1/Q2 — CONFIRMED by user 2026-12-08): each of ORL and VWAP is an independent level; a voided level does not void the other. VWAP level = VWAP value at the breach bar close, frozen for depth and reclaim.
- Runner target (spec open Q3 — CONFIRMED by user): fixed window t−20..t−1, highest high above entry, clamped to [+2.5R, +3.5R]; none above entry → +2.5R.
- Slippage (spec open Q4 — CONFIRMED by user): $0.02 Bucket A + NVDA; $0.03 AVGO, AMD, ARM, QCOM, MRVL; $0.05 MPWR and Buckets C, D. Applied per share on each fill side.
- C-01 (spec open Q5 → answered by our data): source `store/ref/c01_earnings`; block a symbol for session D if a release falls within 24 h before or after any time in D's entry window; unscheduled releases block only after release.
- E-01 fill: signal at trigger bar close → fill at next bar open + slippage if next open ≤ trigger close + 0.05×ATR_14_5m; else no trade (log as `fill_miss`).
- D-04 spread: no historical quotes → proxy spread = 2 × slippage tier; reject if > 0.15×ATR_14_5m. Log it.
- Exit fill order inside one 5-min bar: stop before target (conservative). Gap through stop at a bar open → fill at open.
- Overnight carry runner: keeps stop and target; re-check carry rule at 15:50 each day; X-04 time stop does not re-apply.
- One trade per symbol per session. Equity for R-stats: fixed $100,000 (no compounding); also report a compounding curve.
- Entries only 09:45–15:15 bar closes; R-01, M-02 cooldown, M-03 windows checked at the trigger bar close.

## As-traded scale for every per-share dollar amount (user fix, 2026-12-08)
Adjusted prices shrink old prices (NVDA ≈40× since 2016, AVGO 10×), so a fixed $ per share on adjusted bars overcharges old trades. Rule:
- G exposes a per-session factor `f[sym, D] = raw_price / adjusted_price` (split × dividend back-adjustment; constant within a session).
- Signals and indicators stay on the adjusted scale (ratios unchanged).
- At trade time H converts entry, stop, targets and fills to the as-traded scale (`raw = adj × f`). Shares are whole as-traded shares: `shares_raw = floor(target_risk_$ / (entry_raw − stop_raw))`, then the 30% notional cap.
- Apply on the as-traded scale: slippage tiers ($0.02 / $0.03 / $0.05 per share), clearing $0.0035/share, FINRA TAF $0.000166/share sold (cap $8.30/trade), the X-03 breakeven offset (Entry + $0.02), and the D-04 spread proxy (2 × slippage tier, compared with ATR_14_5m × f). SEC fee uses as-traded notional.
- trades output: add `f`, `entry_raw`, `stop_raw`, `shares_raw`; R-multiples are unchanged by the scale.
- Test: the same synthetic trade at factor 1 and factor 40 gives the same R before costs, and per-share costs scale with shares_raw.

## Outputs (H)
- trades: symbol, bucket, track, date, signal_ts, entry_ts, entry, stop, target1, runner_target, shares, notional, target_risk_$, actual_risk_$, clipped, exits (list), exit_reason, gross_$, cost_$, net_$, R_net (on actual risk), regime, flags.
- funnel per track: pools → sweeps → reclaims → triggers → gate rejects (by rule id) → fills → trades.
- daily equity series.
