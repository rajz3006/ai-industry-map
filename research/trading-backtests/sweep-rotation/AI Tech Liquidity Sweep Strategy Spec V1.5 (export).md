# AI/Tech Liquidity Sweep & Multi-Timeframe Displacement Strategy Specification (V1.5)

Dec 8, 2026 · @Raj N

System architecture, execution engine and backtest verification matrix for an intraday sweep-and-displacement strategy on a 21-symbol AI/tech basket. Each threshold is defined once in Section 3 and carried unchanged into the Section 4 rule matrix and the Section 7 timeline.

## 1. Strategy Overview & Core Hypothesis

### 1.1 Structural Edge & Mechanics

Liquidity accumulates just below obvious higher-timeframe (HTF) daily levels: confirmed multi-day fractal swing lows and the rising 200-day simple moving average. Intraday price discovery routinely sweeps these pools and sets off stop cascades.

When a sweep fails to produce follow-through selling, the liquidity is absorbed and price reprices upward quickly. The strategy pairs daily pool validation with 5-minute order-flow triggers to capture that repricing without chasing extended breakouts or buying unfinished liquidations.

The strategy runs three deterministic execution tracks:

- **Track 1 (Same-Day Reversal):** a live intraday sweep of an unbreached daily liquidity pool, followed by an immediate 5-minute displacement candle with basket confirmation.
- **Track 2 (Continuation Reclaim):** an intraday sweep and reclaim after a prior-day daily sweep that closed back above the pool but lacked full daily displacement.
- **Track 3 (Next-Day Pullback Stabilization):** a controlled pullback into support after a confirmed 5-condition daily displacement candle, with no breakout chasing.

### 1.2 Pre-Backtest Performance Targets

| Metric | Target |
| --- | --- |
| Trade frequency | 0 to 2 executions per trading day (12 to 20 per calendar month) |
| Win rate (W) | 48.0% to 58.0% across all market regimes |
| Average realized R:R | 1.6R to 2.2R |
| Expectancy (E) | +0.25R to +0.45R per trade, measured on actual dollars risked |
| Profit factor (PF) | >= 1.35 (gross profits / gross losses) |
| Maximum drawdown | <= 8.0R over 100+ continuous out-of-sample trades spanning bull, range-bound and correction regimes |

## 2. 21-Symbol AI/Tech Universe & Correlation Sub-Buckets

The 21 symbols split into four sub-buckets by market cap, supply-chain position and macro or yield sensitivity, to cap sector concentration risk.

### 2.1 Universe Segmentation & Concurrency Caps

| Bucket | Category | Symbols | Primary sensitivity drivers | Concurrency cap |
| --- | --- | --- | --- | --- |
| A | Mega-Cap Hyperscalers & Platforms | META, MSFT, AAPL | Broad equity indexes (QQQ/SPY), USD liquidity, corporate capex guidance | Max 1 open position |
| B | Core Compute & Fabless Silicon | NVDA, AVGO, AMD, ARM, QCOM, MRVL, MPWR | SOX index, speculative tech beta, Taiwan geopolitical risk | Max 1 open position |
| C | Semi Equipment, EDA & Networking | AMAT, LRCX, TER, CDNS, ANET, CSCO, TEL | Global WFE cycles, China export control policy, supply chain inventories | Max 1 open position |
| D | AI Power, Grid & Thermal Infrastructure | PWR, EME, TT, CMI | US Treasury yields (IEF/TLT), industrial electrification capex, data center thermal limits | Max 1 open position |

### 2.2 Global Portfolio Constraints

- **Global concurrency cap:** at most 3 open positions across all four buckets. With the 30.0% per-position notional cap (X-02), gross exposure stays at or below 90.0% of equity, which is cash-account compatible with no margin.
- **Correlation lock:** if qualifying setups in different buckets trigger on the same 5-minute candle, priority goes to the largest displacement relative to local volatility, Body / ATR\_14\_5m.

## 3. Multi-Timeframe Sweep & Displacement Architecture

At the 09:45:00 AM ET lock, L-02 routes each armed symbol into exactly one of three tracks. All definitions used below are in 3.4.

### 3.1 Track 1: Live Intraday Sweep of a Daily Liquidity Pool (Same-Day Reversal)

- **Daily liquidity pool:** an unbreached Swing Low (3-bar fractal pivot low over T-4 to T-20, or equal swing lows within 0.20 × ATR\_14D) or a Rising 200-Day SMA.
- **Reference level (locked at 09:45:00 AM ET, L-01):**
  - If abs(Overnight Gap) < 1.00%: Reference Level = min(Daily Pool, Prior Day Low, ORL\_930\_945).
  - If abs(Overnight Gap) >= 1.00%: Reference Level = ORL\_930\_945 (ignore Prior Day Low).
- **Sweep depth (S-01):** from 09:45:00 AM ET, a 5-minute low penetrates the Reference Level by >= 0.15 × ATR\_14\_5m and <= 0.60 × ATR\_14\_5m. The 09:30 AM opening bar never counts.
- **Reclaim (S-02):** a 5-minute close back above the swept Reference Level within 1 to 3 five-minute bars (<= 15 minutes) of the breach bar.
- **Displacement trigger (D-01, D-03):** on the reclaim bar or the next bar (T+1), a green 5-minute candle with:
  - Real body >= 1.40 × ATR\_14\_5m.
  - Close location >= 0.75, meaning (Close - Low) / (High - Low) >= 0.75, the top 25% of the bar's range.
  - Volume >= 1.40 × `SMA(Volume, 20)_5m`.
  - Basket breadth: >= 13 of 21 symbols (61.9%) close above their own prior 5-minute close on the same bar.

### 3.2 Track 2: Prior-Day Sweep Without Daily Displacement (Continuation Reclaim)

- **Daily context:** yesterday's completed daily candle penetrated an active daily liquidity pool by 0.15 × ATR\_14D to 0.75 × ATR\_14D and closed back above it, but did not meet the 5-condition daily displacement criteria (3.3). The symbol stays eligible for up to three consecutive sessions (T+1 to T+3).
- **Reference level:** today's ORL\_930\_945 or intraday VWAP, whichever is swept first after 09:45:00 AM ET.
- **Sweep depth (S-01):** a 5-minute low penetrates the reference level by >= 0.15 × ATR\_14\_5m and <= 0.60 × ATR\_14\_5m, excluding the 09:30 AM opening bar. A breach below 0.15 × ATR\_14\_5m is noise and is ignored. A breach beyond 0.60 × ATR\_14\_5m voids that reference level for the rest of the session.
- **Reclaim (S-02):** a 5-minute close back above the swept level within 1 to 3 five-minute bars (<= 15 minutes) of the breach bar. If bar 3 closes below, that level is void for the rest of the session.
- **Displacement trigger (D-01, D-03):** the same as Track 1. On the reclaim bar or T+1, a green 5-minute candle with real body >= 1.40 × ATR\_14\_5m, close location >= 0.75, volume >= 1.40 × `SMA(Volume, 20)_5m` and basket breadth >= 13 of 21.

### 3.3 Track 3: Prior-Day Daily Displacement Completed (Next-Day Pullback Stabilization)

- **Daily qualification:** within the trailing 1 to 2 sessions after the sweep, the symbol printed a daily displacement candle meeting all five conditions:
  1. Daily high-to-low range >= 1.50 × ATR\_14D.
  2. Daily close in the top 25% of the daily range.
  3. Daily volume >= 1.50 × `SMA(Volume, 20)_Daily`.
  4. Daily close strictly above the swept liquidity pool.
  5. Daily close strictly above the daily open (bullish real body).
- **Anti-chasing gap filter:** if today opens with a gap up larger than 50.0% of the remaining distance from the prior-day close to the Nearest Daily Macro Resistance, all buy signals for that symbol are off for the day.
- **No secondary displacement:** Track 3 never waits for a second 1.40 × ATR\_14\_5m displacement candle, which would force entries at extended local extremes.
- **Pullback stabilization trigger (D-02, D-03):**
  - The system watches for a controlled 5-minute pullback into one of three support zones: yesterday's swept pool level, today's ORL\_930\_945, or intraday VWAP.
  - Entry confirms when a 5-minute rejection candle closes above the preceding 5-minute bar's high, with volume >= 1.00 × `SMA(Volume, 20)_5m` and basket breadth >= 13 of 21.
  - If the pullback penetrates the support zone by more than 0.40 × ATR\_14\_5m, Track 3 is disqualified for the session.
  - The stop (X-01) is today's pullback low minus 0.25 × ATR\_14\_5m. The displacement day's low is not used, because it sits more than 3% below the close and would break the 0.80% stop cap in D-04.

### 3.4 Canonical Definitions & Conventions

This is the only definitions section. Every other section refers here.

- **Notation:** ATR\_14D is the 14-period ATR on daily bars. ATR\_14\_5m is the 14-period ATR on 5-minute bars, excluding the 09:30 opening bar (5.1). ORL\_930\_945 is the lowest low from 09:30:00 to 09:44:59 AM ET. R\_VIX is VIX / VIX3M.
- **Swing Low (daily liquidity pool):** a 3-bar fractal pivot low on daily bars, where Low\[t\] < min(Low\[t-3..t-1\]) and Low\[t\] < min(Low\[t+1..t+3\]). It is confirmed only after session t+3 closes, so at T-1 the most recent confirmable pivot is T-4. Pivots are searched over a trailing T-4 to T-20 window, or equal swing lows within 0.20 × ATR\_14D. This matches the 3-bar pivot used in the MSFT historical backtest.
- **Rising 200-Day SMA:** SMA\_200\[t-1\] > SMA\_200\[t-6\], a strictly positive 5-trading-day slope.
- **Nearest Daily Macro Resistance (Track 3 gap filter):** the lowest level strictly above the prior-day close, Close\[t-1\], among (a) the highest daily high over the trailing 20 sessions (t-20 to t-1), (b) SMA\_50\[t-1\] if overhead and (c) SMA\_200\[t-1\] if overhead. If price sits above both SMAs, it defaults to the trailing 20-day high.
- **Prior Daily Swing High (runner target, X-03):** the highest daily high over the trailing 10 to 20 completed sessions (t-20 to t-1) that sits strictly above the entry price.

## 4. End-to-End Rule Matrix

Rule IDs are used throughout this spec. C-02 is deferred and is not active in V1.5.

| Phase | ID | Rule | Window | Logic & thresholds | On failure |
| --- | --- | --- | --- | --- | --- |
| 1. Pre-market macro gate | M-01 | VIX term structure regime | 08:45–09:25 AM ET | R\_VIX below 0.95: Green (0.20% target risk). 0.95 to 1.00 inclusive: Yellow (0.10% target risk). Above 1.00: Red (inversion). | Red: lock Buckets A, B and C for new entries; Bucket D allowed at 0.10% target risk only. |
|  | M-02 | Asian overnight & carry relay | 08:45–09:25 AM ET | ((Nikkei 225 `^N225` < -1.50%) OR (KOSPI `^KS11` < -1.50%)) AND (USD/JPY `JPY=X` < -0.80%). | Cooldown on Buckets B and C until 10:30 AM ET; ignore their Track 1, 2 and 3 triggers before then. |
|  | M-03 | Macro economic blackout | Pre-market & continuous | T-15 min to T+30 min around FOMC decisions and minutes, CPI, PPI, NFP and Core PCE. | Abort pending orders; no new entries in the window. Half-day sessions are fully blocked. |
| 2. Symbol catalyst filter | C-01 | Earnings proximity | 09:00 AM ET | Official earnings release scheduled within <= 24 hours of entry time. | Block the symbol for the whole session. |
|  | C-02 | Material filing & news shock (deferred, live-only) | 09:00 AM ET (+60 s polling) | (1) Material SEC Form 8-K in the trailing 7 days (Items 1.01, 1.02, 2.04, 4.01, 4.02, 5.02). (2) Local FinBERT score < -0.65 marking a confirmed company-specific shock (DOJ/SEC probe, accounting fraud, guidance cut). Excluded from all backtests, because historical news cannot be replayed point-in-time. | When live: exclude the symbol for the session. Sector-wide sympathy moves and unverified rumors are permitted. |
| 3. Liquidity pool & gap | L-01 | Pool & reference level selection | 09:45:00 AM ET lock | No trades 09:30:00–09:44:59 AM ET. abs(Overnight Gap) < 1.00%: Reference Level = min(Daily Pool, Prior Day Low, ORL\_930\_945). abs(Overnight Gap) >= 1.00%: Reference Level = ORL\_930\_945 (ignore Prior Day Low). | If the reference level is undefined, or a gap leaves no clean ORL, disqualify the symbol for the session. |
|  | L-02 | Track classification | 09:45:00 AM ET lock | Daily displacement within the trailing 1 to 2 sessions: Track 3. Prior-day sweep without daily displacement (eligible T+1 to T+3): Track 2. Fresh unbreached daily pool (Swing Low over T-4 to T-20, or Rising 200-Day SMA): Track 1. | Ambiguous state or missing history: drop the symbol from the session queue. |
| 4. Intraday regime & sweep gate | R-01 | Benchmark & rate guardrail | 09:45 AM–03:15 PM ET, every 5-min close | (1) QQQ >= VWAP\_QQQ - 1.50 × ATR\_14\_5m(QQQ). (2) Intraday decline in IEF (7–10Y Treasury ETF) <= 0.45%. | Pause all new buy entries until both conditions re-clear. |
|  | S-01 | Sweep breach depth | 09:45 AM–03:15 PM ET | Tracks 1 and 2: 5-min low penetrates 0.15 × to 0.60 × ATR\_14\_5m below the active reference level (Track 1: L-01 Reference Level; Track 2: ORL\_930\_945 or intraday VWAP, whichever is swept first). The 09:30 bar is excluded. | Below 0.15 × ATR\_14\_5m: noise, ignore. Beyond 0.60 × ATR\_14\_5m: structural breakdown, that level is void for the day. |
|  | S-02 | Sweep reclaim latency | 09:45 AM–03:15 PM ET | Tracks 1 and 2: 5-min close back above the swept level within 1 to 3 five-minute bars (<= 15 min) of the breach bar. | If bar 3 closes below, that level is void for the rest of the day. |
| 5. Entry trigger & microstructure | D-01 | Track 1 & 2 displacement | Trigger bar close | Green candle with real body >= 1.40 × ATR\_14\_5m and close location >= 0.75. | Wait at most 1 bar after the reclaim; with no displacement, cancel the setup. |
|  | D-02 | Track 3 stabilization | Trigger bar close | Price tests and holds a support zone (ORL\_930\_945, VWAP or swept pool) and a 5-min candle closes above the prior 5-min bar's high. | If the pullback penetrates support by more than 0.40 × ATR\_14\_5m, disqualify Track 3 for the session. |
|  | D-03 | Volume & basket breadth | Trigger bar close | (1) Volume >= 1.40 × `SMA(Volume, 20)_5m` for Tracks 1 and 2, or >= 1.00 × for Track 3. (2) >= 13 of 21 symbols close above their own prior 5-min close. | Reject an isolated single-stock spike. |
|  | D-04 | Spread, headroom & stop cap | Trigger bar close | (1) Live bid-ask spread <= 0.15 × ATR\_14\_5m. (2) If Entry < intraday VWAP, then VWAP - Entry >= 0.75R. (3) Stop distance (Entry - X-01 stop) <= 0.80% of entry price. | Do not route the order. |
|  | E-01 | Order execution | Post-trigger | Marketable limit order capped at trigger close + 0.05 × ATR\_14\_5m. Order TTL 15 seconds. | Cancel any unfilled remainder after 15 seconds; never chase fills. |
| 6. Risk, scaling & exits | X-01 | Hard stop placement | Immediately after fill | Tracks 1 and 2: sweep lowest wick - 0.25 × ATR\_14\_5m. Track 3: today's pullback lowest wick - 0.25 × ATR\_14\_5m, never the displacement-day low. | Never widen the stop; a broker-side stop order is mandatory. |
|  | X-02 | Position sizing (Option A) | Immediately after fill | Shares = floor((Equity × Target Risk %) / (Entry - Stop)). Target risk: Green 0.20%, Yellow 0.10%, Red Bucket D 0.10%. Notional <= 30.0% of equity per position and <= 90.0% gross across 3 positions, no margin. | If shares exceed the 30.0% cap (stops tighter than 0.67% at 0.20% risk, or 0.33% at 0.10%), clip to the cap, log `Actual_Risk_$` = Shares × (Entry - Stop) and measure every R-multiple against it. |
|  | X-03 | Scale-out & runner | In trade | Target 1: sell 50% at max(intraday VWAP, Entry + 1.25R) and move the stop to Entry + $0.02. Runner: target the Prior Daily Swing High (+2.5R to +3.5R). Overnight carry only if unrealized gain >= +1.50R and R\_VIX < 0.95. | Exit the remaining 50% automatically if the breakeven stop is touched. |
|  | X-04 | Time stop & EOD flatten | In trade | (1) Tracks 1 and 2: exit at market if unrealized PnL <= 0.00R after 15 five-minute bars (75 min) from entry. (2) Track 3: exempt; X-01 and the EOD flatten govern it. (3) Flatten every position not qualifying for carry at 03:50:00 PM ET. | No overnight carry unless all X-03 carry conditions hold. |
|  | X-05 | Daily circuit breaker | Account level | Realized daily loss reaches -2.0R (in actual risked R), or 2 consecutive losing trades in one session. | Lock down: cancel working orders and halt entries until 08:45 AM ET next session. |

## 5. Backtest Implementation & Hygiene

### 5.1 Point-in-Time Data Integrity

- **Zero lookahead bias:** daily indicators (SMA\_200, SMA\_50, ATR\_14D, Swing Lows over T-4 to T-20, trailing highs) compute strictly through session T-1. Intraday values append bar by bar with no backward revision.
- **Corporate actions:** use split- and dividend-adjusted prices while preserving volume parity.
- **Opening bar exclusion:** the 09:30:00–09:34:59 AM ET bar is excluded from the 14-period 5-minute ATR to avoid opening-auction distortion.
- **Feed parity (IEX vs consolidated SIP):** Alpaca Basic streams real-time IEX quotes and bars, about 2–3% of US consolidated volume. Relative-volume ratios (D-03) and spread checks (D-04) are computed only against the same feed's own rolling baseline: IEX-to-IEX live and in the Stage 2 audit, SIP-to-SIP in Stage 1. No fixed raw share-count thresholds are applied across feeds.

### 5.2 Friction & Cost Modeling

- **Slippage:** $0.02/share for Bucket A (META, MSFT, AAPL) and NVDA. $0.04 to $0.05/share for mid-to-large hardware and industrial names (Buckets C and D: AMAT, CDNS, PWR, EME, TEL, MPWR).
- **Fees:** SEC Section 31 fee on gross sell notional; FINRA TAF at $0.000166/share sold, capped at $8.30 per trade; exchange and clearing baseline at $0.0035/share.

### 5.3 Two-Stage Validation & Factor Ablation

Alpaca historical SIP bars go back to 2016 (about 10 years), while historical IEX bars start in 2020 (about 6 years). Validation therefore runs in two stages.

**Stage 1: 10-year structural edge and ablation (historical SIP, 2016–2026).** Run the ablation matrix on consolidated SIP bars to confirm positive standalone expectancy across regimes.

| Run | Name | Configuration |
| --- | --- | --- |
| 00 | Baseline | Full V1.5 specification: M-01 to X-05 active, C-02 excluded |
| 01 | No VIX | Remove the M-01 VIX term structure filter |
| 02 | No Breadth | Remove the 13-of-21 breadth condition in D-03 |
| 03 | No Catalyst | Deferred until C-02 is live, since Run 00 already runs without C-02 |
| 04 | Track 1 only | Isolate the live intraday sweep edge |
| 05 | Track 2 only | Isolate the prior-day sweep continuation edge |
| 06 | Track 3 only | Isolate the post-displacement pullback edge |

**Stage 2: 6-year feed-parity audit (historical IEX vs SIP, 2020–2026).** Re-run Run 00 on Alpaca historical IEX bars over the 2020–2026 overlap. Measure the signal agreement rate, D-03 relative-volume drift and D-04 spread-rejection differences against SIP. If IEX noise materially degrades expectancy, either relax the live IEX relative-volume gate or upgrade to a live SIP feed before deploying capital.

**Reporting:** for every run, report Sharpe, Sortino, win rate, profit factor, max drawdown and expectancy normalized to actual dollars risked.

## 6. Technical Infrastructure ($0 Stack)

The stack runs backtests and live paper execution at $0 per month. Layers 3 to 5 and the async polling daemon serve C-02 only, so they are deferred and optional until C-02 goes live.

### 6.1 Infrastructure Layers

| Layer | Status | Tool / provider | Role & rules served | Free tier & limits |
| --- | --- | --- | --- | --- |
| 1. Market data & execution | Active | Alpaca Basic API (`alpaca-py`) | Live IEX quotes and bars; historical SIP (2016+) and IEX (2020+) bars; paper and live marketable limit orders (E-01) | $0/mo, 200 API calls/min, $0 commissions. The real-time stream is IEX (about 2–3% of volume), so the Stage 2 audit is required before live capital. |
| 2. Macro & overnight indices | Active | yfinance + FRED | Pre-market snapshots (`^VIX`, `^VIX3M`, `^N225`, `^KS11`, `JPY=X`) and daily history for M-01 and M-02; Alpaca supplies live intraday QQQ and IEF for R-01 | $0/mo; best for pre-market snapshots and daily history |
| 3. SEC filings | Deferred (C-02) | edgartools | Polls material Form 8-K filings (Items 1.01, 1.02, 2.04, 4.01, 4.02, 5.02) and Form 4 data | $0/mo; direct SEC EDGAR access, needs a User-Agent header with an email |
| 4. News feed | Deferred (C-02) | Alpaca News API or Finnhub Free | Breaking headlines and summaries | $0/mo; Alpaca Basic 200 calls/min or Finnhub Free 60 calls/min |
| 5. Sentiment & rumor engine | Deferred (C-02) | FinBERT (ProsusAI/finbert) + Ollama | Local headline scoring against the -0.65 shock threshold; rumor vs fundamental shock classification | $0/mo; runs locally on Apple Silicon or CPU, no external LLM API cost |
| 6. Backtest & live state engine | Active | Python (pandas, numpy, vectorbt / backtrader) + SQLite | Runs the Stage 1 and Stage 2 backtests; persists per-symbol armed state for sub-200 ms bar-close routing | $0/mo; local open source |

### 6.2 Operational Prerequisites

- **Environment:** export APCA-API-KEY-ID and APCA-API-SECRET-KEY. When Layer 3 goes live, also set the SEC EDGAR User-Agent string (`SampleCompany AdminContact@domain.com`).
- **Point-in-time data store:** stage and index historical SIP (2016–2026) and IEX (2020–2026) 5-minute OHLCV bars plus macro series in local SQLite or Parquet before running Stage 1 and Stage 2.
- **Async polling daemon (deferred, optional):** a 60-second background loop that polls EDGAR 8-K filings, news feeds and local FinBERT/Ollama, and caches a per-symbol armed = True/False flag in SQLite so bar-close execution reads it in < 200 ms. Needed only once C-02 is live.

## 7. Daily Session Run & Execution Timeline

```text
DAILY TRADING SESSION TIMELINE (ALL TIMES ET) — 21-SYMBOL AI/TECH ENGINE (V1.5)
│
├── 08:45 AM ── [PHASE 1: PRE-MARKET MACRO GATE] (local Python / yfinance)
│   ├── M-01: VIX / VIX3M term structure
│   │   ├── < 0.95     ──► GREEN  (0.20% target risk, all 4 buckets active)
│   │   ├── 0.95–1.00  ──► YELLOW (0.10% target risk, all 4 buckets active)
│   │   └── > 1.00     ──► RED    (lock Buckets A, B, C; Bucket D only at 0.10% risk)
│   ├── M-02: Asian overnight & carry relay (^N225, ^KS11, JPY=X)
│   │   └── (Nikkei < -1.50% OR KOSPI < -1.50%) AND USD/JPY < -0.80% ──► cooldown Buckets B & C until 10:30 AM
│   └── M-03: Economic calendar (FOMC, CPI, PPI, NFP, Core PCE)
│       └── Event today ──► entry blackout T-15m to T+30m | half-day session = full abort
│
├── 09:00 AM ── [PHASE 2: SYMBOL CATALYST FILTER]
│   ├── C-01: Earnings proximity ──► drop symbols reporting within <= 24h
│   ├── C-02: 8-K / news / FinBERT ──► DEFERRED (live-only, not in backtest)
│   └── Snapshot pushed to Vercel dashboard (aiprobe.vannmex.com)
│
├── 09:30 AM ── [OPENING AUCTION BUFFER] (09:30:00 – 09:44:59 AM)
│   └── NO-TRADE WINDOW (09:30 bar excluded from 14-period 5-min ATR)
│
├── 09:45 AM ── [PHASE 3: LEVEL LOCK & TRACK ROUTING]
│   ├── L-01: Lock Track 1 reference level
│   │   ├── abs(Gap) < 1.00%  ──► min(Daily Pool, Prior Day Low, ORL 9:30–9:45)
│   │   └── abs(Gap) >= 1.00% ──► ORL 9:30–9:45 only (ignore PDL)
│   └── L-02: Route each armed symbol into 1 of 3 tracks
│       ├── Track 3: 5-condition daily displacement in last 1–2 sessions ──► pullback stabilization (abort if gap-up > 50% to resistance)
│       ├── Track 2: daily sweep without displacement (T+1 to T+3)      ──► continuation reclaim
│       └── Track 1: unbreached pool (3-bar fractal T-4 to T-20 or rising 200d SMA) ──► live intraday sweep
│
├── 09:45 AM – 03:15 PM ── [PHASES 4 & 5: 5-MINUTE EXECUTION LOOP] (< 200 ms per bar close)
│   ├── R-01: every 5-min close
│   │   └── QQQ < VWAP - 1.50x 5m ATR  OR  IEF down > 0.45% ──► pause new entries
│   ├── S-01 / S-02 (Tracks 1 & 2): breach 0.15x–0.60x 5m ATR below level, close back above within 1–3 bars
│   │   └── Level: Track 1 = L-01 lock; Track 2 = ORL or VWAP, whichever is swept first
│   ├── D-01 / D-02 / D-03: trigger candle
│   │   ├── Tracks 1 & 2: green body >= 1.40x 5m ATR, close in top 25%, vol >= 1.40x 20-bar avg
│   │   ├── Track 3: holds ORL / VWAP / swept pool (<= 0.40x ATR penetration), closes > prior 5m high, vol >= 1.00x
│   │   └── Breadth (all tracks): >= 13 of 21 symbols close > their own prior 5m close
│   └── D-04 / E-01: microstructure gate & routing
│       ├── Spread <= 0.15x 5m ATR, stop <= 0.80% of entry, room to VWAP >= 0.75R
│       ├── Concurrency: max 1 open per bucket, max 3 open total
│       └── Marketable limit (trigger close + 0.05x ATR, 15-sec TTL) via Alpaca
│
├── IN-TRADE ── [PHASE 6: RISK & EXIT MANAGEMENT]
│   ├── X-01: stop = sweep low - 0.25x ATR (Tracks 1 & 2) | today's pullback low - 0.25x ATR (Track 3)
│   ├── X-02: risk 0.20% Green / 0.10% Yellow / 0.10% Red Bucket D; <= 30% notional per position, <= 90% gross; R on actual $ risked
│   ├── X-03: T1 sell 50% at max(VWAP, Entry + 1.25R), stop to Entry + $0.02 | runner to Prior Daily Swing High (+2.5R to +3.5R)
│   ├── X-04: Tracks 1 & 2 exit if PnL <= 0.00R after 15 bars (75 min); Track 3 exempt
│   └── X-05: shutdown at -2.0R daily loss or 2 consecutive losses
│
└── 03:50 PM ── [EOD RECONCILIATION & DASHBOARD SYNC]
    ├── Flatten all positions (carry only if runner >= +1.50R AND R_VIX < 0.95)
    └── Write session telemetry, run IDs and trade logs to SQLite & Vercel UI (aiprobe.vannmex.com)
```

### Execution Architecture

- **Synchronous bar-close execution (< 200 ms):** at each 5-minute close (XX:X5:00), the engine reads the cached SQLite flags with live 5-minute OHLCV and bid-ask ticks from Alpaca and routes orders.
- **Asynchronous background polling:** deferred with C-02 (see 6.2).
- **Cloud monitoring & telemetry (`aiprobe.vannmex.com`):** Vercel hosts a lightweight monitoring dashboard and manual-override interface fed by webhooks from the local Mac engine, which avoids serverless cron timing limits on 5-minute intervals.

## Open Questions

No value is assumed for these; each needs a decision before the Stage 1 run.

1. **Track 2 second level:** if the first swept level (ORL or VWAP) is voided by S-01 or S-02, can the other level still set up Track 2 later in the same session?
2. **VWAP as a sweep level:** VWAP moves every bar. Are breach depth and reclaim measured against the VWAP value on the breach bar, or each bar's own VWAP?
3. **Runner target:** what happens when no daily high above entry exists in the t-20 to t-1 window, or when it sits outside +2.5R to +3.5R? And does "10 to 20 sessions" mean a fixed 20-session window?
4. **Slippage tiers:** AVGO, AMD, ARM, QCOM and MRVL (Bucket B) have no slippage tier, and MPWR sits in Bucket B but is priced with the Bucket C and D names.
5. **Earnings data source:** C-01 is active, but no layer in 6.1 names where earnings dates come from.
