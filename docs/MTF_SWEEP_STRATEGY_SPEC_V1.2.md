# **AI/Tech Liquidity Sweep & Multi-Timeframe Displacement Strategy Specification (V1.2V1.2)**

System Architecture, Execution Engine & Backtest Verification Matrix

# **1\. Strategy Overview & Core Hypothesis**

## **1.1 Structural Edge & Mechanics**

The AI/Tech Liquidity Sweep & Multi-Timeframe Displacement Strategy is a quantitative intraday and short-term swing model operating across an institutional 21-symbol AI/technology basket. The core thesis posits that major institutional liquidity accumulates outside obvious Higher-Timeframe (HTF) daily structural inflection levels—specifically multi-day swing lows and key moving averages. Stop-loss cascading and predatory algorithmic liquidity seeking routinely breach these pools during intraday price discovery.

When an intraday breach fails to generate follow-through selling, liquidity is absorbed. Subsequent institutional accumulation generates high-velocity multi-timeframe displacement. By coupling Higher-Timeframe (Daily) liquidity pool validation with Precision Intraday (5-Minute) order-flow triggers, the strategy captures directional repricing while systematically mitigating the risk of chasing extended breakouts or fading unexhausted liquidations.

The strategy reconciles three explicit execution tracks across temporal regimes:

* **Track 1 (Same-Day Reversal):** Live intraday sweep of an unbreached daily liquidity pool with immediate 5-minute displacement and cross-sectional basket confirmation.  
* **Track 2 (Continuation Reclaim):** Intraday re-test or opening sweep following a prior-day daily sweep that closed back above liquidity but lacked daily expansion velocity.  
* **Track 3 (Next-Day Pullback Stabilization):** High-probability pullbacks into support after a confirmed, completed prior-day daily displacement candle, eliminating top-ticking and aggressive breakout chases.

## **1.2 Pre-Backtest Quantitative Performance Targets**

* **Trade Frequency:** 0 to 2 executions per trading day (12 to 20 trade allocations per calendar month).  
* **System Win Rate (\$W\$):** 48.0% to 58.0% across all market regimes.  
* **Average Risk-to-Reward Ratio (\$R:R\$):** 1.6R to 2.2R realized.  
* **Target Mathematical Expectancy (\$E\$):** \$+0.25R\$ to \$+0.45R\$ per executed trade unit.  
* **Profit Factor (\$PF\$):** \$\\ge 1.35\$ (Gross Profits / Gross Losses).  
* **Maximum Drawdown (\$MaxDD\$):** \$\\le 8.0R\$ evaluated over continuous 100+ out-of-sample trade runs encompassing bull, range-bound, and correction regimes.

## **1.3 Standardized Definitions Glossary**

* **Swing Low (Daily Liquidity Pool):** A 5-bar fractal pivot low on the daily chart—a daily bar whose Low is strictly lower than the 5 preceding daily bars and 5 following daily bars (confirmed only after the 5 right-side bars have closed to guarantee zero lookahead bias).  
* **Rising 200-Day SMA:** Defined unambiguously as `SMA_200[T-1] > SMA_200[T-6]` (current prior-close 200-day SMA strictly greater than its value 5 trading days earlier).  
* **Prior Daily Swing High (Runner Target):** The highest daily High over the trailing 10 to 20 completed sessions (`T-1` through `T-20`), or the most recent confirmed 5-bar daily fractal pivot high strictly above entry price.  
* **Nearest Daily Macro Resistance (Track 3 Gap Filter):** The lowest structural resistance ceiling strictly above prior-day close (`T-1`), defined as `Min(Trailing 20-Day High, 50-Day SMA, 200-Day SMA)` among levels sitting above `Close[T-1]` (defaulting to Trailing 20-Day High if price is above both SMAs).

# **2\. 21-Symbol AI/Tech Universe & Correlation Sub-Buckets**

To avoid catastrophic sector concentration risk, the 21 target assets are segmented into four structurally distinct sub-baskets based on capital capitalization, supply-chain positioning, and macro/yield sensitivity.

## **2.1 Universe Segmentation & Concurrency Caps**

| Bucket ID | Category | Universe Symbols | Primary Sensitivity Drivers | Bucket Concurrency Cap |
| :---- | :---- | :---- | :---- | :---- |
| **Bucket A** | Mega-Cap Hyperscalers & Platforms | META, MSFT, AAPL | Broad equity indexes (QQQ/SPY), USD liquidity, corporate capex guidance. | Max 1 Open Position |
| **Bucket B** | Core Compute & Fabless Silicon | NVDA, AVGO, AMD, ARM, QCOM, MRVL, MPWR | SOX index, speculative tech beta, Taiwan geopolitical risk, high beta. | Max 1 Open Position |
| **Bucket C** | Semi Equipment, EDA & Networking | AMAT, LRCX, TER, CDNS, ANET, CSCO, TEL | Global WFE cycles, China export control policy, supply chain inventories. | Max 1 Open Position |
| **Bucket D** | AI Power, Grid & Thermal Infrastructure | PWR, EME, TT, CMI | US Treasury yields (IEF/TLT), industrial electrification capex, data center thermal limits. | Max 1 Open Position |

## **2.2 Global Portfolio Constraints**

* **Global Basket Concurrency Cap:** At no point may the engine hold more than **three (3) total open positions** simultaneously across all sub-buckets.  
* **Correlation Lock:** If two qualifying setups trigger simultaneously within the same 5-minute candle in different buckets, priority is assigned to the setup displaying the largest displacement magnitude relative to its local 5-minute ATR (`Body / ATR_14_5m`).

# **3\. Merged Multi-Timeframe Displacement & Sweep Architecture**

The architecture routes market context into one of three deterministic tracks.

## **3.1 Setup Track 1 — Live Intraday Sweep of Daily Liquidity Pool (Same-Day Reversal)**

* **Daily Liquidity Pool Definition:** An unbreached multi-day swing low (defined over a trailing 5-day to 20-day lookback window) or the flat/rising 200-day Simple Moving Average (SMA).  
* **Intraday Sweep Window & Threshold (Post-9:45 AM ET):**  
  * Starting strictly at 09:45:00 AM ET, the 5-minute low penetrates below the Daily Reference Level:  
    \$\$\\text{Reference Level} \= \\begin{cases} \\min(\\text{Daily Pool}, \\text{PDL}, \\text{ORL}*{930\\text{--}945}), & \\text{if } \|\\text{Gap}\| \< 1.0% \\ \\text{ORL}*{930\\text{--}945}, & \\text{if } \|\\text{Gap}\| \\ge 1.0% \\end{cases}\$\$  
  * Sweep Penetration Depth: The minimum penetration beyond the level must be \$\\ge 0.15 \\times \\text{ATR}*{14\_5m}\$ and must not exceed \$0.60 \\times \\text{ATR}*{14\_5m}\$ (excluding the opening 09:30 AM candle).  
  * Reclaim Requirement: The market must print a 5-minute close back above the swept reference level within 1 to 3 five-minute bars (5 to 15 minutes total).  
* **Intraday Displacement Trigger:** On the reclaim bar or the immediately subsequent bar (\$T+1\$), price must print a green expansion candle meeting:  
  * Candle Real Body: \$\\ge 1.40 \\times \\text{ATR}\_{14\_5m}\$.  
  * Close Location: \$\\ge 75%\$ of the bar's high-low range:  
    \$\$\\frac{\\text{Close} \- \\text{Low}}{\\text{High} \- \\text{Low}} \\ge 0.75\$\$  
  * Volume Threshold: Bar volume \$\\ge 1.40 \\times \\text{SMA}(\\text{Volume}, 20)\_{5m}\$.  
  * Simultaneous Basket Breadth: At the exact close of the trigger bar, \$\\ge 13\$ of the 21 universe symbols (\$61.9%\$) must simultaneously record a 5-minute close above their prior 5-minute bar close.

## **3.2 Setup Track 2 — Prior-Day Sweep Without Daily Displacement (Continuation Reclaim)**

* **Daily Context Qualification:** Yesterday's completed daily candle penetrated below an active daily liquidity pool by \$0.15 \\times \\text{ATR}*{14\\text{D}}\$ to \$0.75 \\times \\text{ATR}*{14\\text{D}}\$ and closed back above the level, but **failed** to fulfill the 5-condition Daily Displacement criteria (defined in Section 3.3). The system tracks this level for up to three consecutive trading sessions (\$T+1\$ to \$T+3\$).  
* **Intraday Execution Trigger (Post-9:45 AM ET):**  
  * Price tests or sweeps either the current day's Opening Range Low (\$\\text{ORL}\_{930\\text{--}945}\$) or intraday Volume-Weighted Average Price (VWAP).  
  * The symbol triggers an intraday displacement candle meeting all primary 5-minute requirements: Real body \$\\ge 1.40 \\times \\text{ATR}*{14\_5m}\$, close in the upper 25% of the bar range, volume \$\\ge 1.40 \\times \\text{SMA}(\\text{Volume}, 20\)*{5m}\$, and basket breadth \$\\ge 13/21\$ positive inflections.

## **3.3 Setup Track 3 — Prior-Day Daily Displacement Completed (Next-Day Pullback Stabilization)**

* **Daily Qualification Criteria:** Within the trailing 1 to 2 sessions post-sweep, the symbol must have validated an institutional displacement day by satisfying all five criteria:  
  1. Daily High-to-Low Range \$\\ge 1.50 \\times \\text{ATR}\_{14\\text{D}}\$.  
  2. Daily Close within the top 25% of the absolute daily range.  
  3. Daily Volume \$\\ge 1.50 \\times \\text{SMA}(\\text{Volume}, 20)\_{\\text{Daily}}\$.  
  4. Daily Close strictly above the swept liquidity pool.  
  5. Daily Close strictly above the daily Open (bullish real body).  
* **Anti-Chasing & Gap Filter:** If the current day opens with an overnight gap-up exceeding \$50.0%\$ of the remaining distance from prior-day close to the nearest daily macro resistance level, all buy signals for that symbol are aborted for the day.  
* **No Secondary Displacement Rule:** The system strictly prohibits requiring or waiting for an aggressive \$1.4\\times \\text{ATR}\$ 5-minute displacement candle, which forces entries at local extremes.  
* **Pullback Stabilization Trigger:**

## **3.4 Definitions & Mathematical Conventions**

* **Swing Low (Daily Liquidity Pool):** A confirmed 5-bar fractal pivot low on daily bars, defined as \$\\text{Low}\[t\] \< \\min(\\text{Low}\[t-5 \\dots t-1\])\$ and \$\\text{Low}\[t\] \< \\min(\\text{Low}\[t+1 \\dots t+5\])\$, confirmed strictly after session \$t+5\$ closes (guaranteeing zero lookahead bias) over a trailing 5-to-20 trading day lookback window, or equal swing lows within \$0.20 \\times \\text{ATR}\_{14\\text{D}}\$.  
* **Rising 200-Day SMA:** \$\\text{SMA}\_{200}\[t-1\] \> \\text{SMA}\_{200}\[t-6\]\$ (strictly positive 5-trading-day moving average slope).  
* **Nearest Daily Macro Resistance (Track 3 Gap Filter):** The minimum of the nearest overhead levels strictly above the prior-day close among: (a) highest daily High over trailing 20 sessions (\$t-20\$ to \$t-1\$), (b) overhead \$\\text{SMA}\_{50}\[t-1\]\$, or (c) overhead \$\\text{SMA}\_{200}\[t-1\]\$.  
* **Prior Daily Swing High (Runner Target in X-03):** Highest daily High over the trailing 10 to 20 trading sessions (\$t-20\$ to \$t-1\$) strictly above entry price.  
  * System monitors a controlled 5-minute retracement into one of three structural support zones: Yesterday's swept pool level, current session \$\\text{ORL}\_{930\\text{--}945}\$, or intraday VWAP.  
  * Entry confirms when a 5-minute rejection candle closes above the preceding 5-minute bar high with volume \$\\ge 1.0 \\times \\text{SMA}(\\text{Volume}, 20)\_{5m}\$ and basket breadth \$\\ge 13/21\$ positive inflections.

# **4\. Complete End-to-End Rule Matrix**

| Phase | Rule ID | Rule Name | Evaluation Window | Quantitative Logic & Exact Thresholds | Failure Action / State Rejection |
| :---- | :---- | :---- | :---- | :---- | :---- |
| **Phase 1: Pre-Market Macro Gate** | **M-01** | VIX Term Structure Regime | 08:45–09:25 AM ET | Calculate metric \$R\_{\\text{VIX}} \= \\text{VIX} / \\text{VIX3M}\$.• \$R\_{\\text{VIX}} \< 0.95\$: Green Regime (Full Size).• \$0.95 \\le R\_{\\text{VIX}} \\le 1.00\$: Yellow Regime (50% Size).• \$R\_{\\text{VIX}} \> 1.00\$: Inversion / Red Regime. | If \$R\_{\\text{VIX}} \> 1.00\$, immediately lock Buckets A, B, and C for all new entries. Bucket D permitted only at 50% risk. |
|  | **M-02** | Asian Overnight & Carry Relay | 08:45–09:25 AM ET | Check overnight performance with explicit grouping: ((Nikkei 225 \[`^N225`\] \$\< \-1.50%\$) OR (KOSPI \[`^KS11`\] \$\< \-1.50%\$)) AND (USD/JPY \[`JPY=X`\] \$\< \-0.80%\$ \[Yen surge\]). | Impose an automated trading cooldown on Buckets B and C until 10:30 AM ET. Track 1/2/3 triggers ignored prior to 10:30 AM. |
|  | **M-03** | Macro Economic Blackout | Pre-Market & Continuous | Blackout window: \$T \- 15\\text{ min}\$ to \$T \+ 30\\text{ min}\$ around high-impact prints: FOMC rate decisions/minutes, CPI, PPI, NFP, Core PCE. | Abort all pending orders. No new entries permitted during blackout window. Half-day market sessions fully blocked. |
| **Phase 2: Symbol Catalyst Filter** | **C-01** | Earnings Release Proximity | 09:00 AM ET (+60s polling) | Official corporate earnings release scheduled within \$\\le 24\$ hours of entry time. | Absolute block on target symbol. Drop symbol from universe for the session. |
|  | **C-02** | Material Filing & News Shock | 09:00 AM ET (+60s polling) | (1) Material SEC Form 8-K filings in trailing 7 days (Items 1.01, 1.02, 2.04, 4.01, 4.02, 5.02).(2) Local NLP/FinBERT classification score \$\< \-0.65\$ denoting catastrophic company-specific shocks (DOJ/SEC probes, accounting fraud). | Exclude symbol from execution eligibility. Sector-wide sympathetic contagion or unverified social rumors are permitted. |
| **Phase 3: Liquidity Pool & Gap Adjustment** | **L-01** | Pool & Reference Level Selection | 09:45:00 AM ET Lock | Absolute rule: Zero trading executions permitted between 09:30:00 and 09:44:59 AM ET.• If \$\|\\text{Overnight Gap}\| \< 1.0%\$: \$\\text{Reference Level} \= \\min(\\text{Daily Pool}, \\text{PDL}, \\text{ORL}\_{930\\text{--}945})\$.• If \$\|\\text{Overnight Gap}\| \\ge 1.0%\$: \$\\text{Reference Level} \= \\text{ORL}\_{930\\text{--}945}\$ (ignore PDL).\|\\text{Gap}\| \< 1.00%\$: \$\\text{Reference Level} \= \\min(\\text{Daily Pool}, \\text{Prior Day Low}, \\text{ORL}\_{930\\text{--}945})\$.• If \$\|\\text{Gap}\| \\ge 1.00%\$: \$\\text{Reference Level} \= \\text{ORL}\_{930\\text{--}945}\$ (ignore Prior Day Low). | If penetration depth fails criteria or reference level is invalid, drop symbol from current session queue.If 09:45 AM reference level is undefined or continuous gap exceeds bounds without clean ORL, disqualify symbol for session. |
|  | **L-02** | Track Classification | 09:45:00 AM ET Lock | Classify symbol state machine:• Daily displacement completed within past 2 days \$\\rightarrow\$ Route to Track 3.• Prior-day sweep without displacement \$\\rightarrow\$ Route to Track 2.• Fresh unbreached HTF pool active \$\\rightarrow\$ Route to Track 1\. | If state ambiguous or historical data missing, drop symbol from current session queue. |
| **Phase 4: Intraday Regime & Sweep Gate** | **R-01** | Benchmark & Rate Guardrail | 09:45 AM–03:15 PM ET | Continuous verification on every 5-minute bar close:(1) \$\\text{QQQ} \\ge \\text{VWAP}*{\\text{QQQ}} \- 1.50 \\times \\text{ATR}*{14\_5m(\\text{QQQ})}\$.(2) Intraday decline in 7-10 Year Treasury ETF (`IEF`) \$\\le 0.45%\$. | If either condition breaches, transition system to standby. Suppress all new buy entries until condition re-clears. |
|  | **S-01** | Sweep Breach Depth | 09:45 AM–03:15 PM ET | For Track 1: 5-minute low reaches between \$0.15 \\times \\text{ATR}*{14\_5m}\$ and \$0.60 \\times \\text{ATR}*{14\_5m}\$ below the Phase 3 Reference Level. Exclude 09:30 AM candle metrics. | Penetration \$\< 0.15\\times \\text{ATR}\$ \= No Sweep (ignore). Penetration \$\> 0.60\\times \\text{ATR}\$ \= Structural breakdown (void setup). |
|  | **S-02** | Sweep Reclaim Latency | 09:45 AM–03:15 PM ET | Candle close back above the swept reference level must print within 1 to 3 five-minute bars (\$T \\le 15\\text{ min}\$) from initial breach bar. | If close above level is not established by bar 3, mark as failed reclaim. Invalidate setup for rest of day. |
| **Phase 5: Entry Trigger & Microstructure Gate** | **D-01** | Track 1 & 2 Displacement | Trigger Bar Close | (1) Green candle real body \$\\ge 1.40 \\times \\text{ATR}\_{14\_5m}\$.(2) Close in top 25% of bar range: \$(\\text{Close} \- \\text{Low}) / (\\text{High} \- \\text{Low}) \\ge 0.75\$. | Invalidate entry trigger. Maintain tracking only if next bar forms an immediate valid displacement. |
|  | **D-02** | Track 3 Stabilization | Trigger Bar Close | Price tests and holds support (\$\\text{ORL}\_{930\\text{--}945}\$, VWAP, or swept pool); prints 5-minute candle closing above prior 5-minute bar high. | If pullback penetrates support by \$\> 0.40 \\times \\text{ATR}\_{14\_5m}\$, disqualify Track 3 setup for the session. |
|  | **D-03** | Volume & Basket Breadth | Trigger Bar Close | (1) Volume \$\\ge 1.40 \\times \\text{SMA}(\\text{Vol}, 20\)*{5m}\$ (Track 1/2) or \$\\ge 1.0 \\times \\text{SMA}(\\text{Vol}, 20\)*{5m}\$ (Track 3).(2) Concurrent breadth: \$\\ge 13\$ of 21 basket assets print 5-min close \$\>\$ prior 5-min close. | Reject entry. Do not enter without synchronized multi-symbol institutional participation. |
|  | **D-04** | Execution Spread & Headroom | Trigger Bar Close | (1) Live Bid-Ask spread \$\\le 0.15 \\times \\text{ATR}\_{14\_5m}\$.(2) If entry price is below intraday VWAP, required headroom: \$\\text{VWAP} \- \\text{Entry} \\ge 0.75R\$.(3) Maximum hard stop distance \$\\le 0.80%1.00%\$ of entry price. | Reject order routing if spread is blown out, VWAP ceiling limits profit potential, or stop distance violates limits. |
|  | **E-01** | Order Execution Mechanics | Post-Trigger | Route Marketable Limit Order capped at \$\\text{Trigger Close} \+ 0.05 \\times \\text{ATR}\_{14\_5m}\$. Order validity: exactly 15 seconds. | If order is not filled within 15 seconds, cancel remainder immediately. Do not chase fills beyond slippage envelope. |
| **Phase 6: Risk, Scaling & Exits** | **X-01** | Hard Stop-Loss Placement | Post-Fill Immediate | • Track 1 & 2: Stop Level \= \$\\text{Sweep Lowest Wick} \- 0.25 \\times \\text{ATR}*{14\_5m}\$.• Track 3: Stop Level \= \$\\min(\\text{Pullback Low}, \\text{Prior Daily Displacement Low}) \- 0.25 \\times \\text{ATR}*{14\_5m}\$. | Never widen hard stop under any circumstances. Mandatory automated broker-side stop routing. |
|  | **X-02** | Position Sizing Engine | Post-Fill Immediate | Sizing formula: \$\\text{Shares} \= (\\text{Equity} \\times \\text{Risk %}) / (\\text{Entry} \- \\text{Stop})\$.• Green Regime (\$R\_{\\text{VIX}} \< 0.95\$): 30.0%\$ of total equity (maximum gross portfolio exposure \$\\le 90.0%\$ across 3 concurrent positions). If a tight stop (\< 1.67% on Green days) hits the 30.0% notional ceiling, clip shares to 30.0% equity and log actual realized risk \$R \= \\text{Notional} \\times \\text{Stop %}\$Target Risk \= 0.50% equity.• Yellow Regime (\$0.95 \\le R\_{\\text{VIX}} \\le 1.00\$): Target Risk \= 0.25% equity.• Maximum notional capital per position \$\\le 25.0%\$ of total equity. Effective risk calculation: \$\\text{Actual\\\_Risk\\\_\\\$} \= \\text{Shares} \\times (\\text{Entry} \- \\text{Stop})\$. Normalize all backtest R-multiples against actual risked dollars rather than unclipped target risk. | Clip position size to respect the 30% maximum equity allocation ceiling and log adjusted R25.0% maximum equity allocation ceiling (allowing 3 concurrent positions within 75% gross exposure). |
|  | **X-03** | Scale-Out & Trailing Stop | In-Trade Management | Target 1: Sell 50% of position at \$\\max(\\text{Intraday VWAP}, \\text{Entry} \+ 1.25R)\$. Upon T1 execution, advance stop-loss to \$\\text{Entry} \+ \$0.02\$ (breakeven).Runner: Target prior daily swing high (\$+2.5R\$ to \$+3.5R\$). Overnight carry allowed only if unrealized profit \$\\ge \+1.50R\$ and \$R\_{\\text{VIX}} \< 0.95\$. | If unrealized runner touches breakeven stop, exit remaining 50% position automatically. |
|  | **X-04** | Time Stop & EOD Flattening | In-Trade Management | (1) Time Stop (Track 1 & 2): If unrealized PnL is \$\\le 0.00R\$ (flat or negative) after exactly 12 bars (60 minutes) from entry, exit full position at market.(2) Track 3 Time Stop: Exempt from 60-minute chop exit; governed by hard stop (X-01) and EOD flattening.(3) EOD Sweep: Flatten all non-qualifying intraday positions at 03:50:00 PM ET. | Forbid carry into market close unless all Section X-03 overnight runner conditions are satisfied. |
|  | **X-05** | Daily Circuit Breaker | Account Level | If portfolio realizes \$-2.0R\$ cumulative daily loss OR incurs 2 consecutive losing trades within the same session. | Complete system lockdown. Cancel all working orders and halt trading until next trading day 08:45 AM ET. |

# **5\. Backtest Implementation & Hygiene Requirements**

## **5.1 Point-in-Time Data Integrity & Precision**

* **Zero Lookahead Bias:** Daily indicators (\$\\text{SMA}*{200}\$, \$\\text{ATR}*{14\\text{D}}\$, 20-day high/low) must strictly compute from data through session \$T-1\$. Current session intraday updates must append tick-by-tick without backward contamination.  
* **Corporate Actions & Adjustments:** Backtesting engines must utilize Point-in-Time split-adjusted and dividend-adjusted price matrices. For intraday volume profiling, historical adjustments must maintain cash-flow parity without distorting historical raw share volume thresholds.  
* **Opening Bar Exclusion:** The first 5-minute candle of the continuous trading session (09:30:00 to 09:34:59 AM ET) exhibits structural auction volatility and wide spreads; it must be completely excluded from the rolling 14-period 5-minute ATR calculations.  
* **Data Feed Parity (IEX vs. Consolidated SIP):** Because free Alpaca Basic streams IEX quotes and bars (\~2–3% of total U.S. consolidated equity volume), historical backtesting and live execution must maintain strict feed parity. All live 5-minute relative volume checks (Rule **D-03**) and bid-ask spread limits (Rule **D-04**) must evaluate against the execution feed's own rolling baseline (e.g., IEX rolling volume SMA and IEX quotes) rather than raw consolidated SIP share counts. Backtest implementations must either replicate IEX-sampled data or evaluate feed-normalized relative dimensionless ratios without static raw share-count thresholds.  
* IEX vs. Consolidated SIP Parity: Real-time streaming from Alpaca Basic provides IEX volume (\~2% to 3% of consolidated volume) and top-of-book quotes, whereas historical backtest bars reflect consolidated SIP volume. Engines must enforce feed-matched relative calibration: rolling 20-bar volume averages (SMA(Volume, 20)\_5m) must strictly compute within the same feed (IEX-to-IEX in live paper/execution; consolidated-to-consolidated in historical backtesting). Never utilize fixed raw share-count thresholds across feeds, and log IEX vs. consolidated fill sensitivity during paper execution.

## **5.2 Realistic Friction & Microstructure Cost Modeling**

* **Slippage Modeling:** Execute trades with a deterministic dynamic slippage model:  
  * Mega-Cap Assets (Bucket A: META, MSFT, AAPL) and high-liquidity Bucket B names (NVDA): \$\$0.02\$ per share slippage.  
  * Mid-to-Large Hardware and Industrial assets (Buckets C and D: AMAT, CDNS, PWR, EME): \$\$0.04\$ to \$\$0.05\$ per share slippage.  
* **Regulatory & Exchange Fees:** Apply standard transaction fees:  
  * SEC Section 31 Transaction Fee: Current statutory rate multiplied by total gross dollar volume sold.  
  * FINRA Trading Activity Fee (TAF): \$\$0.000166\$ per share sold (maximum \$\$8.30\$ per trade).  
  * Exchange routing and clearing baseline: \$\$0.0035\$ per share executed.

## **5.3 Mandatory Factor Ablation Testing Framework**

To validate that strategy outperformance originates from structural edge rather than overparameterized data-mining, backtest implementations must record full factor ablation matrix runs across a continuous minimum 10-year test horizon:

```
+-----------------------------------------------------------------------------------+
|                           MANDATORY FACTOR ABLATION SUITE                         |
+-------------------+---------------------------------------------------------------+
| Run ID            | Configuration Description                                     |
+-------------------+---------------------------------------------------------------+
| Run 00 (Baseline) | Full system specification (All rules M-01 through X-05 active)|
| Run 01 (No VIX)   | Remove M-01 VIX Term Structure regime allocation filter       |
| Run 02 (No Breadth| Remove D-03 13/21 cross-sectional basket breadth trigger      |
| Run 03 (No Cat)   | Remove Phase 2 corporate catalyst & 8-K NLP filtering         |
| Run 04 (Track 1)  | Execute Track 1 alone (isolate live intraday sweep edge)      |
| Run 05 (Track 2)  | Execute Track 2 alone (isolate prior sweep reclaim edge)      |
| Run 06 (Track 3)  | Execute Track 3 alone (isolate post-displacement edge)        |
+-------------------+---------------------------------------------------------------+
```

The resulting evaluation report must generate segregated Sharpe ratios, Sortino metrics, win rates, and maximum drawdown profiles for all runs, confirming positive standalone expectancy for each track and statistically significant marginal risk-adjusted return additions for each protective filter.

# **6\. Technical Infrastructure & \$0 Free Stack Prerequisites**

To deploy the quantitative liquidity sweep engine across both historical backtesting and live paper execution without recurring overhead, the following \$0/month open-source infrastructure stack satisfies all execution latency, macro filtering, filing parsing, and sentiment classification requirements.

## **6.1 Core Zero-Cost Infrastructure Layers**

| Stack Layer | Tool / Provider | Strategy Responsibility & Rule Alignment | Free Tier Specifications & Limits |
| :---- | :---- | :---- | :---- |
| **Layer 1: Market Data & Execution** | Alpaca Basic API (`alpaca-py`) | Real-time IEX quotes, 5-minute & daily bars, and paper/live marketable limit order execution (**E-01**). Note: IEX volume represents \~2–3% of consolidated volume; relative volume (**D-03**) and spread (**D-04**) evaluate against IEX internal rolling baselines. | \$0/mo; 200 API calls/min; 7+ years historical bars; \$0 stock/ETF commissions. Real-time stream uses IEX quotes/volume; relative volume metrics require IEX-to-IEX calibration. |
| **Layer 2: Macro & Overnight Indices** | `yfinance` \+ FRED | Pre-market snapshots (`^VIX`, `^VIX3M`, `^N225`, `^KS11`, `JPY=X`) and daily history for Rules **M-01** and **M-02** (paired with Alpaca for live intraday `QQQ` and `IEF` ticks under **R-01**). | \$0/mo; best used for pre-market snapshots and daily history. |
| **Layer 3: Official SEC Filings** | `edgartools` (`pip install edgartools`) | Async polling for material Form 8-K filings (Items 1.01, 1.02, 2.04, 4.01, 4.02, 5.02) and Form 4 insider data under Rule **C-02**. | \$0/mo; unlimited access directly from SEC EDGAR with no API key required (requires setting a User-Agent header/email). |
| **Layer 4: Real-Time News Feed** | Alpaca News API (`alpaca-py`) or Finnhub Free (`finnhub-python`) | Breaking company headlines and summaries for pre-entry catalyst checks (**C-02**). | \$0/mo; Alpaca Basic (200 calls/min) or Finnhub Free (60 calls/min). |
| **Layer 5: Local Sentiment & Rumor Engine** | FinBERT (`ProsusAI/finbert` via Hugging Face `transformers`) \+ Ollama (local LLM) | Scores headline sentiment (\< \-0.65 shock threshold) and classifies sector sympathy/rumors vs. confirmed company-specific fundamental shocks locally. | \$0/mo; runs locally on Apple Silicon / CPU with zero external LLM API costs. |
| **Layer 6: Backtest & Live State Engine** | Python (`pandas`, `numpy`, `vectorbt` / `backtrader`) \+ SQLite | Executes the 10-year factor ablation matrix (Run 00–Run 06\) and persists 60-second async armed states for sub-200ms bar-close order routing. | \$0/mo; open-source local execution. |

## **6.2 Operational Prerequisite Checklist**

* **Asynchronous Polling Daemon:** Deploy an asynchronous 60-second background daemon polling slow external endpoints (SEC EDGAR Form 8-K filings, real-time news APIs, and local FinBERT/Ollama sentiment classification) so that live bar-close execution evaluates pre-cached armed state flags in under 200ms without inline HTTP or inference latency.  
* **Environment Configuration:** Export mandatory API credentials and compliance identity strings in the local environment, specifically `APCA-API-KEY-ID`, `APCA-API-SECRET-KEY`, and the declared SEC EDGAR `User-Agent` header formatting (`SampleCompany AdminContact@domain.com`).  
* **Point-in-Time Data Store:** Stage and index all historical 5-minute OHLCV bars, corporate action adjustments, and macro reference time series in a local SQLite or Parquet database prior to initiating factor ablation test runs (**Run 00** through **Run 06**) to guarantee zero lookahead bias and reproducible backtest runs.

# **7\. Sample Daily Session Run & Synchronous/Asynchronous Execution Timeline**

```
DAILY TRADING SESSION TIMELINE (ALL TIMES ET) — 21-SYMBOL AI/TECH ENGINE (V1.2)
│
├── 08:45 AM ── [PHASE 1: PRE-MARKET MACRO GATE] (Local Python / yfinance)
│   ├── M-01: Check VIX / VIX3M Term Structure
│   │   ├── < 0.95  ──► GREEN REGIME (0.50% risk/trade, all 4 buckets active)
│   │   ├── 0.95–1.00 ► YELLOW REGIME (0.25% risk/trade, all 4 buckets active)
│   │   └── > 1.00  ──► RED REGIME (Lock Buckets A, B, C; Bucket D only @ 0.25% risk)
│   ├── M-02: Check Asian Overnight & Carry Relay (^N225, ^KS11, JPY=X)
│   │   └── ((Nikkei < -1.5% OR KOSPI < -1.5%) AND USD/JPY < -0.8%) ──► Cooldown Buckets B & C until 10:30 AM
│   └── M-03: Check Economic Calendar (FOMC, CPI, PPI, NFP, Core PCE)
│       └── Scheduled today ──► Arm hard entry blackout (T-15m to T+30m) | Half-day = Full Abort
│
├── 09:00 AM ── [PHASE 2: SYMBOL CATALYST & ASYNC DAEMON START] (60-sec background loop)
│   ├── C-01: Earnings Proximity Filter ──► Drop symbols reporting within <= 24h
│   ├── C-02: SEC EDGAR 8-K (edgartools) + Alpaca News + Local FinBERT/Ollama
│   │   ├── Material negative 8-K (7d) or FinBERT < -0.65 shock ──► Disqualify symbol for session
│   │   └── Sector sympathy / unverified rumor / clean ──► Keep symbol ARMED in SQLite state
│   └── Sync snapshot pushed to Vercel dashboard (aiprobe.vannmex.com)
│
├── 09:30 AM ── [OPENING AUCTION BUFFER] (09:30:00 – 09:44:59 AM)
│   └── STRICT NO-TRADE WINDOW (Exclude 09:30 bar from rolling 14-period 5-min ATR)
│
├── 09:45 AM ── [PHASE 3: LIQUIDITY LEVEL LOCK & TRACK ROUTING]
│   ├── L-01: Lock Reference Level
│   │   ├── |Overnight Gap| < 1.0%  ──► Min(Daily Pool, Prior Day Low, ORL 9:30–9:45)
│   │   └── |Overnight Gap| >= 1.0% ──► ORL 9:30–9:45 only (ignore PDL)
│   └── L-02: Route Each Armed Symbol Into 1 of 3 Tracks
│       ├── Track 1: Untouched Daily Pool (5–20d swing low or 200d SMA) ──► Live Intraday Sweep
│       ├── Track 2: Prior-day daily sweep w/o daily displacement yet  ──► Continuation Reclaim
│       └── Track 3: Prior-day 5-rule daily displacement completed     ──► Pullback Stabilization (abort if gap-up > 50% to target)
│
├── 09:45 AM – 03:15 PM ── [PHASES 4 & 5: 5-MINUTE EXECUTION LOOP] (< 200ms per bar close)
│   ├── R-01: Continuous Macro Guardrail (Every 5-min close)
│   │   └── QQQ < (VWAP - 1.5x 5m ATR) OR IEF down > 0.45% intraday ──► Pause all new entries
│   ├── S-01 / S-02: Sweep & Reclaim Check (Tracks 1 & 2)
│   │   └── Pierces level by 0.15x–0.60x 5m ATR & closes back above within 1–3 bars
│   ├── D-01 / D-02 / D-03: Trigger Candle Confirmation
│   │   ├── Track 1 & 2: Green body >= 1.4x 5m ATR, close in top 25%, vol >= 1.4x 20-bar avg
│   │   ├── Track 3: Pullback holds ORL/VWAP/swept pool & closes > prior 5m high (vol >= 1.0x)
│   │   └── BASKET BREADTH (All Tracks): >= 13 of 21 symbols close > their own prior 5m close
│   └── D-04 / E-01: Microstructure Gate & Order Routing
│       ├── Check Spread <= 0.15x 5m ATR, Stop <= 0.80%, Room-to-VWAP >= 0.75R
│       ├── Check Concurrency: Max 1 open per Bucket (A/B/C/D) & Max 3 open total
│       └── Route Marketable Limit Order (Close + 0.05x ATR, 15-sec TTL) via Alpaca API
│
├── IN-TRADE ── [PHASE 6: ACTIVE RISK & EXIT MANAGEMENT]
│   ├── X-01 / X-02: Stop-Loss (Low - 0.25x ATR) & Sizing (<= 30% notional equity cap per trade, 90% gross portfolio)
│   ├── X-03: Target 1 ──► Sell 50% at Max(VWAP, Entry + 1.25R) + move stop to Breakeven (+$0.02)
│   │         Runner   ──► Trail toward prior daily high (+2.5R to +3.5R)
│   ├── X-04: Time Stop ──► Tracks 1 & 2 exit if PnL <= 0.00R after 15 bars (75 min); Track 3 exempt
│   └── X-05: Daily Circuit Breaker ──► Hard system shutdown at -2.0R daily loss or 2 consecutive losses
│
└── 03:50 PM ── [END-OF-DAY RECONCILIATION & DASHBOARD SYNC]
    ├── Flatten all intraday positions (unless runner >= +1.50R AND VIX/VIX3M < 0.95 for overnight swing)
    └── Write session telemetry, run IDs, and trade logs to SQLite & Vercel UI (aiprobe.vannmex.com)
```

## **Synchronous vs. Asynchronous Execution Architecture**

* **Asynchronous Background Polling (60-second loop):** Polls SEC EDGAR (`edgartools`), news feeds, and local FinBERT/Ollama sentiment models in the background, updating a cached `armed = True/False` flag per symbol in SQLite.  
* **Synchronous Bar-Close Execution (\< 200ms latency):** Evaluates pre-cached SQLite flags alongside live 5-minute OHLCV and bid-ask ticks from Alpaca at each 5-minute close (`XX:X5:00`) for sub-200ms order routing.  
* **Cloud Monitoring & Telemetry (`aiprobe.vannmex.com`):** Vercel serves as a lightweight monitoring dashboard and manual override interface receiving webhook payloads from the local Mac engine, avoiding serverless cron timing constraints on 5-minute intervals.