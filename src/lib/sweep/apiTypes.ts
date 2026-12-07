// API response shapes for /api/sweep (list, symbol detail, pooled backtest).
// The route returns these; the Sweep Setups UI renders them and computes nothing.
// Engine-level types come from ./types.ts (Agent A's contract).

import type {
  ExitReason,
  Funnel,
  Side,
  SweepParams,
  SweepState,
  SymbolSnapshot,
  Trade,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

/** Cost settings used to turn gross R into net R. Basis points of price. */
export interface CostParams {
  slippageBps: number; // per side, every fill (default 5)
  stopSlippageBps: number; // extra on stop and gap exits (default 10)
  commissionPerShare: number; // default 0 (in dollars per share; converted to R with the trade's risk)
}

export const DEFAULT_COST_PARAMS: CostParams = {
  slippageBps: 5,
  stopSlippageBps: 10,
  commissionPerShare: 0,
};

/** Portfolio caps from the spec's "Position sizing and portfolio caps" section. */
export interface PortfolioParams {
  startEquity: number; // 100,000
  riskPct: number; // 0.005 of current equity per trade
  maxPositionPct: number; // 0.20 of equity per position
  maxOpenTrades: number; // 5
  maxOpenRiskPct: number; // 0.025 of equity; a trade after its partial (stop at breakeven) counts 0
  maxPerSector: number; // 2 open trades per sector in the same direction
  maxCorr: number; // 0.8: skip if 60-day return correlation with an open same-direction position is above this
  corrLookback: number; // 60 sessions
  minShortPrice: number; // 5: skip shorts under this price
}

export const DEFAULT_PORTFOLIO_PARAMS: PortfolioParams = {
  startEquity: 100_000,
  riskPct: 0.005,
  maxPositionPct: 0.2,
  maxOpenTrades: 5,
  maxOpenRiskPct: 0.025,
  maxPerSector: 2,
  maxCorr: 0.8,
  corrLookback: 60,
  minShortPrice: 5,
};

/** Provider, feed and survivorship text shown on every view (D8). */
export interface SweepDataNote {
  provider: string; // "Alpaca"
  feed: string; // "SIP"
  adjustment: string; // "split-adjusted, no dividend adjustment"
  historyStart: string; // first bar date in the data (2016-01-04)
  asOfSession: string; // last completed session used
  survivorship: string; // plain-language note: today's map symbols only
  text: string[]; // ready-to-show ASD-STE100 sentences
}

// ---------------------------------------------------------------------------
// Backtest statistics
// ---------------------------------------------------------------------------

export type ExitReasonCounts = Record<ExitReason, number>;

/** Stats for one set of trades. R values are net of costs unless the block says "gross". */
export interface TradeStats {
  trades: number;
  wins: number; // R > 0
  winRate: number | null; // 0–1; null with 0 trades
  avgR: number | null;
  medianR: number | null;
  totalR: number;
  profitFactor: number | null; // sum of wins / |sum of losses|; null when there are no losses (or no trades)
  maxDrawdownR: number; // largest peak-to-trough fall of cumulative R (positive number)
  maxDrawdownPct: number; // same, on an equity curve that risks riskPct per trade, compounding (0–1, positive)
  avgDaysHeld: number | null;
  exitReasons: ExitReasonCounts;
  /** Bootstrap 90% confidence interval on avg R (seeded, deterministic). null with fewer than 2 trades. */
  avgRCI90: { low: number; high: number } | null;
}

/** One closed trade as the backtest tables show it. */
export interface BacktestTradeRow {
  id: string;
  symbol: string;
  side: Side;
  sweepDate: string;
  signalDate: string;
  entryDate: string;
  entry: number;
  stop: number;
  target: number;
  targetType: "pool" | "fallback";
  partialDone: boolean;
  exitDate: string;
  exitPrice: number;
  exitReason: ExitReason;
  daysHeld: number;
  grossR: number;
  netR: number; // costs ×1
  netR2x: number; // costs ×2
  trend: "above" | "below" | null;
}

export interface YearStats {
  year: number; // by entry date
  stats: TradeStats;
}

export interface SideBacktest {
  side: Side;
  /** Costs ×1 (the headline numbers). */
  stats: TradeStats;
  /** Before costs. */
  statsGross: TradeStats;
  /** Costs ×2. */
  statsCosts2x: TradeStats;
  byYear: YearStats[];
  byTrend: { above: TradeStats; below: TradeStats; unknown: TradeStats };
  /** In-sample block 2016–2020 (data starts 2016-01-04) vs out-of-sample 2021+ (by entry date). */
  inSample: TradeStats;
  outOfSample: TradeStats;
  funnel: Funnel;
  trades: BacktestTradeRow[];
}

export interface RandomEntryBaseline {
  runs: number; // 1,000
  tradesPerRun: number; // same count as the real trades
  meanAvgR: number | null; // mean over runs of each run's avg R (net of costs)
  p5AvgR: number | null;
  p95AvgR: number | null;
  /** Percent of runs whose avg R is below the real avg R (0–100). null with no real trades. */
  realPercentile: number | null;
}

export interface SideBaselines {
  /** Displacement only (engine displacementOnly mode): steps 3 and 4 skipped. Costs ×1. */
  displacementOnly: TradeStats;
  /** Random entry dates, same count, same stop/partial/target/time rules. */
  randomEntry: RandomEntryBaseline;
}

export interface BuyAndHoldBaseline {
  startDate: string; // first entry date of any trade, or scan start
  endDate: string; // last bar
  totalReturnPct: number | null; // dividends included when total-return closes exist, else price only
  dividendsIncluded: boolean;
}

/** One symbol's backtest, long and short. */
export interface SymbolBacktestReport {
  symbol: string;
  from: string; // first scanned date
  to: string; // last bar date
  costs: CostParams;
  long: SideBacktest;
  short: SideBacktest;
  baselines: {
    buyAndHold: BuyAndHoldBaseline;
    long: SideBaselines;
    short: SideBaselines;
  };
  /** ASD-STE100 sentences. Never calls the result an edge (one symbol never has 100 pooled trades). */
  verdict: string[];
}

// ---------------------------------------------------------------------------
// List view
// ---------------------------------------------------------------------------

export type SweepFlag = "buy" | "short" | "in-trade" | "in-progress" | "waiting" | "data-error";

export interface SweepListSide {
  state: SweepState;
  step: 0 | 1 | 2 | 3 | 4;
  flag: SweepFlag; // this side's own flag
  nextDeadline: string | null;
  nearestPool: number | null;
  distanceAtr: number | null;
}

/** Tiny per-side backtest summary for the list ("how this strategy did here"). Net R, costs ×1. */
export interface SweepListBacktestSummary {
  trades: number;
  winRate: number | null;
  avgR: number | null;
  totalR: number;
}

export interface SweepListRow {
  symbol: string;
  name: string;
  category: string; // map category (also the "sector" for the portfolio cap)
  lastClose: number | null;
  lastDate: string | null;
  atr: number | null;
  long: SweepListSide;
  short: SweepListSide;
  openTradeR: number | null; // open trade P&L in R at the last close (either side)
  flag: SweepFlag; // summary: buy > short > in-trade > in-progress > waiting; data-error alone
  errorReason: string | null;
  backtest: { long: SweepListBacktestSummary; short: SweepListBacktestSummary };
}

export interface SweepListResponse {
  asOfSession: string;
  generatedAt: string; // ISO time
  params: SweepParams;
  costs: CostParams;
  /** Sorted: furthest step on either side first (signals first), DATA_ERROR rows last. */
  rows: SweepListRow[];
  dataNote: SweepDataNote;
  /** Symbols whose price data did not load this time (a provider failure, not bad data). Cached only briefly. */
  loadFailures?: string[];
}

// ---------------------------------------------------------------------------
// Symbol detail
// ---------------------------------------------------------------------------

export interface SweepSymbolResponse {
  symbol: string;
  name: string;
  category: string;
  asOfSession: string;
  generatedAt: string;
  /** null when the data checks failed; errorReason says why. */
  snapshot: SymbolSnapshot | null;
  backtest: SymbolBacktestReport | null;
  errorReason: string | null;
  dataNote: SweepDataNote;
}

// ---------------------------------------------------------------------------
// Pooled view
// ---------------------------------------------------------------------------

export interface PooledSymbolRow {
  symbol: string;
  category: string;
  longTrades: number;
  longTotalR: number;
  shortTrades: number;
  shortTotalR: number;
  trades: number;
  totalR: number;
}

export interface PooledSide {
  side: Side;
  stats: TradeStats;
  statsGross: TradeStats;
  statsCosts2x: TradeStats;
  byYear: YearStats[];
  byTrend: { above: TradeStats; below: TradeStats; unknown: TradeStats };
  inSample: TradeStats;
  outOfSample: TradeStats;
  /** Every symbol except MSFT (the defaults were chosen on MSFT). */
  excludingMsft: TradeStats;
  funnel: Funnel;
  baselines: SideBaselines;
}

export type CapName =
  | "maxOpenTrades"
  | "maxOpenRisk"
  | "maxPositionSize" // position trimmed to the cap; counted, the trade is still taken if shares ≥ 1
  | "sector"
  | "correlation"
  | "symbolOpen"
  | "shortPrice"
  | "zeroShares";

export interface EquityPoint {
  date: string;
  equity: number;
}

export interface PortfolioTradeRow {
  symbol: string;
  side: Side;
  entryDate: string;
  exitDate: string;
  shares: number;
  netR: number;
  pnl: number; // dollars
}

export interface PortfolioResult {
  params: PortfolioParams;
  startDate: string;
  endDate: string;
  startEquity: number;
  finalEquity: number;
  totalReturnPct: number;
  cagrPct: number | null;
  maxDrawdownPct: number; // positive, 0–100
  tradesTaken: number;
  signals: number; // every candidate entry the sim saw
  skippedByCap: Record<CapName, number>;
  equityCurve: EquityPoint[]; // one point per session (thinned to ≤ 600 points for the response)
  trades: PortfolioTradeRow[]; // last 200 taken trades
  /** Equal-weight buy and hold of the universe over the same dates (rebalanced never). */
  buyAndHold: { finalEquity: number; totalReturnPct: number; cagrPct: number | null; maxDrawdownPct: number; equityCurve: EquityPoint[] };
}

export interface SweepPooledResponse {
  asOfSession: string;
  generatedAt: string;
  params: SweepParams;
  costs: CostParams;
  symbolCount: number; // symbols with usable data
  long: PooledSide;
  short: PooledSide;
  perSymbol: PooledSymbolRow[]; // sorted by total R, best first
  /** True when long + short pooled trades < 100: the result is not proven, and the UI must say so. */
  notProven: boolean;
  totalTrades: number;
  portfolio: PortfolioResult;
  verdict: string[];
  dataNote: SweepDataNote;
  /** Symbols left out because their price data did not load this time. Cached only briefly. */
  loadFailures?: string[];
}

/** Error body for any /api/sweep failure. */
export interface SweepErrorResponse {
  error: string;
}

export type { Trade };
