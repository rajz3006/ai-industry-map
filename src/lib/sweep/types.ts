// Shared contract for the "Sweep Setups" tab: the pure rule engine (src/lib/sweep/engine.ts),
// the data layer (data.ts), the backtest/API layer and the UI all build against these types.
// Spec: docs/SWEEP_STRATEGY_SPEC.md. Every rule threshold lives in SweepParams; no symbol
// numbers are hard-coded anywhere in the engine.
//
// Price conventions: every price in this file is a real (chart) price, gross of costs and
// slippage. The report layer applies costs from Trade.legs. Dates are "YYYY-MM-DD", the US
// Eastern session date. Indexes are positions in the bars array the engine was given.

/** One daily bar. Split-adjusted prices and volume, no dividend adjustment. Sorted ascending, one row per session. */
export interface SweepBar {
  date: string; // YYYY-MM-DD, US Eastern session date
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type Side = "long" | "short";

/**
 * Rule thresholds. Field names are the spec's config keys in camelCase
 * (sweep_depth_atr → sweepDepthAtr, etc.). Defaults: DEFAULT_SWEEP_PARAMS.
 */
export interface SweepParams {
  atrLen: number; // Wilder ATR length (14)
  volAvgLen: number; // volume average length, sessions before t (20)
  macdFast: number; // 12
  macdSlow: number; // 26
  macdSignal: number; // 9
  smaLen: number; // trend line for "trend" reporting and the chart (200)
  swingK: number; // bars each side of a swing point (3)
  poolLookback: number; // sessions searched for swing pools (120)
  usePriorWeek: boolean; // prior-week low/high as pools (true)
  sweepDepthAtr: number; // max sweep depth past the pool, in ATR (1.5)
  dispWindow: number; // sessions after the sweep bar to find displacement; sweep bar may be D (3)
  dispRangeAtr: number; // min displacement range, in ATR (1.5)
  closeZone: number; // close must be in this top (long) / bottom (short) fraction of the range (0.25)
  dispRvol: number; // min displacement volume vs avg_vol (1.5)
  holdBars: number; // closes after D that must hold the level (2)
  momWindow: number; // last session after D for the momentum signal (5)
  stopBufferAtr: number; // stop distance past the sweep extreme, in ATR (0.1)
  partialR: number; // half is sold at E + partialR × R (1.0)
  minTargetR: number; // nearest pool target must be at least this many R away (1.0)
  fallbackTargetR: number; // target when no pool qualifies (2.0)
  timeStopBars: number; // sessions after entry (entry day = 0) before the rest is sold at the close (15)
  riskPct: number; // fraction of equity risked per trade, for the plan's share count (0.005)
  scanStart: number; // first bar index the engine scans, so indicators are warm (260)
  chartSessions: number; // sessions shown on the chart (121)
  poolChartAtr: number; // unswept pools within this many ATR of the last close are drawn (3)
  farAwayAtr: number; // nearest pool further than this many ATR away → step 1 shows "far away" (3)
  /**
   * Baseline mode: enter at the next open after step 2 (displacement), same stop and exits.
   * Steps 3 and 4 are skipped. Used by the "displacement only" backtest baseline.
   */
  displacementOnly: boolean;
  /**
   * After a failed setup the scan resumes at s+1. A replayed setup could then "signal" on a bar
   * that is earlier than a bar the engine already examined — a signal nobody could have seen live.
   * false (default): such a signal is dropped (setup fails at step 4, reason "stale"), which keeps
   * the engine free of look-ahead. true: keep it (literal replay).
   */
  allowRetroactiveSignals: boolean;
}

export const DEFAULT_SWEEP_PARAMS: SweepParams = {
  atrLen: 14,
  volAvgLen: 20,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  smaLen: 200,
  swingK: 3,
  poolLookback: 120,
  usePriorWeek: true,
  sweepDepthAtr: 1.5,
  dispWindow: 3,
  dispRangeAtr: 1.5,
  closeZone: 0.25,
  dispRvol: 1.5,
  holdBars: 2,
  momWindow: 5,
  stopBufferAtr: 0.1,
  partialR: 1.0,
  minTargetR: 1.0,
  fallbackTargetR: 2.0,
  timeStopBars: 15,
  riskPct: 0.005,
  scanStart: 260,
  chartSessions: 121,
  poolChartAtr: 3,
  farAwayAtr: 3,
  displacementOnly: false,
  allowRetroactiveSignals: false,
};

/** A resting-stop level. Long side: lows below price. Short side: highs above price. */
export interface Pool {
  price: number;
  type: "swing" | "prior_week";
  formedDate: string; // the bar that made the low/high
  side: Side; // "long" = a pool below price that the long setup sweeps; "short" = a pool above price
}

export type SweepState =
  | "IDLE"
  | "SWEPT"
  | "HOLDING"
  | "MOMENTUM_WATCH"
  | "SIGNAL"
  | "IN_TRADE"
  | "DATA_ERROR";

export type Step = 1 | 2 | 3 | 4;

export type FailReason =
  | "breakdown" // step 2: the sweep went deeper than sweepDepthAtr × atr_prev[s]
  | "no_displacement" // step 2: no bar in the window passed all five checks
  | "hold_failed" // step 3: a close at or below L (long) / at or above L (short)
  | "lost_level" // step 4: a close back through L while waiting for momentum
  | "expired" // step 4: no momentum signal by D + momWindow
  | "stale"; // step 4: signal bar earlier than a bar already examined (see allowRetroactiveSignals)

/** One attempt through the four steps, starting at a sweep bar. */
export interface Setup {
  id: string; // `${side}-${sweepDate}` (unique: at most one setup per side per sweep bar)
  side: Side;
  outcome: "in_progress" | "failed" | "signal";
  /** Current state when outcome is "in_progress" (SWEPT/HOLDING/MOMENTUM_WATCH); else null. */
  stateAtEnd: SweepState | null;
  sweepDate: string;
  sweepIndex: number;
  pool: Pool; // the swept pool (L = pool.price): lowest swept pool (long) / highest (short)
  level: number; // L
  sweepExtreme: number; // X: lowest low (long) / highest high (short) from s through D (or through the last bar examined in step 2)
  atrAtSweep: number; // atr_prev[s], the breakdown yardstick
  displacementDate: string | null;
  displacementIndex: number | null;
  dispRangeAtr: number | null; // (high − low) / atr_prev[D]
  closeLocationPct: number | null; // 0–100: where the close sits in D's range, measured from the low (long) / from the high (short)
  dispRvol: number | null; // volume[D] / avg_vol[D]
  holdDates: string[]; // closes that held (0..holdBars)
  signalDate: string | null;
  signalIndex: number | null;
  failedStep: Step | null;
  failReason: FailReason | null;
  failDate: string | null; // bar where the failure became known
}

export type ExitReason = "stop" | "breakeven" | "target" | "time";

/** One fill that closes part of a position. Fractions sum to 1 for a closed trade. */
export interface TradeLeg {
  fraction: number; // 0.5 for each half when the partial filled, else 1
  date: string;
  index: number;
  price: number; // gross fill price
  reason: "partial" | ExitReason;
  atOpen: boolean; // filled at the open because the open was through the stop (gap exit → extra stop slippage)
}

export interface Trade {
  id: string; // = setupId
  setupId: string;
  side: Side;
  status: "closed" | "open" | "gap_skipped";
  sweepDate: string;
  signalDate: string;
  signalIndex: number;
  entryDate: string;
  entryIndex: number;
  entry: number; // E = open of the bar after the signal
  stop: number; // initial stop S = X ∓ stopBufferAtr × atr_prev[signal]
  risk: number; // R = |E − S| in points (≤ 0 → gap_skipped)
  riskAtr: number; // R / atr_prev[signal] (ranking key for portfolio caps)
  dispRvol: number | null; // displacement relative volume (ranking key)
  partialLevel: number; // E ± partialR × R
  partialDone: boolean;
  partialDate: string | null;
  partialPrice: number | null;
  target: number;
  targetType: "pool" | "fallback";
  targetPool: Pool | null;
  timeStopDate: string | null; // date of bar entry + timeStopBars, if it exists in the data
  exitDate: string | null; // null while open or when gap_skipped
  exitIndex: number | null;
  exitPrice: number | null; // price of the final leg
  exitReason: ExitReason | null;
  legs: TradeLeg[];
  rMultiple: number | null; // gross R, weighted over both halves; null when gap_skipped; mark-to-close for open trades
  daysHeld: number | null; // exitIndex − entryIndex (sessions); for open trades, lastIndex − entryIndex
  gapSkipped: boolean;
  signalClose: number;
  sma200AtSignal: number | null;
  trend: "above" | "below" | null; // signal close vs the 200-day SMA
  /** Open trades only: current stop (E after the partial), sessions left to the time stop. */
  currentStop: number | null;
  daysLeft: number | null;
}

export interface Funnel {
  sweepDays: number; // bars from scanStart where a pool was swept, whatever the machine state (MSFT long: 228)
  sweeps: number; // setups started (a sweep bar the engine scanned; sweep days inside a running setup or trade are not scanned)
  displacements: number; // passed step 2
  holds: number; // passed step 3
  momentumSignals: number; // passed step 4 (includes a SIGNAL on the last bar and gap-skipped signals)
  entries: number; // filled entries (closed + open trades)
}

export type MarkerLetter = "S" | "D" | "H" | "M" | "E" | "T" | "X" | "B" | "Z";

/** A chart letter. Long letters go under the bar, short letters above it. */
export interface Marker {
  date: string;
  index: number;
  side: Side;
  letter: MarkerLetter;
  setupId: string;
  failed?: Step; // set on every letter of a failed setup: the step it failed at (draw grey)
}

export type ChecklistStatus = "waiting" | "now" | "done" | "failed" | "far away";

/** The numbers behind one checklist step, for the next session unless noted. */
export interface ChecklistNumbers {
  pool?: number | null; // L (or the nearest pool when IDLE)
  floor?: number | null; // long: L − sweepDepthAtr × atr; short side: the ceiling L + …
  minRange?: number; // dispRangeAtr × atr (points)
  minVolume?: number; // dispRvol × avg_vol (shares)
  holdLevel?: number | null; // closes must stay above (long) / below (short) this
  trigger?: number | null; // step 4: close must beat this (max high since D / min low since D)
  macdHist?: number; // histogram at the last bar
  macdDirection?: "rising" | "falling" | "flat"; // last bar vs the bar before
  deadline?: string | null; // last date this step can pass
}

export interface ChecklistStep {
  step: Step;
  title: string; // "Sweep", "Displacement", "Hold", "Momentum"
  status: ChecklistStatus;
  detail: string; // plain-language (ASD-STE100) text with the numbers
  numbers: ChecklistNumbers;
}

/** Trade plan column for one side. Estimates when no trade is open; live values when one is. */
export interface SidePlan {
  kind: "estimate" | "open_trade";
  entry: number | null; // estimated entry, or the live entry fill
  entryBasis: string; // plain text: how the entry was estimated
  stop: number | null;
  oneR: number | null; // risk per share in points
  partial: number | null; // E ± partialR × R (null after the partial filled)
  targets: number[]; // pool prices beyond the entry, nearest first (the first qualifying one is the target)
  target: number | null; // the target the trade uses (pool or fallback)
  targetType: "pool" | "fallback" | null;
  timeStopDate: string | null; // may be an estimate (weekdays) when it is past the last bar
  shares: number | null; // floor(riskPct × account / R)
  account: number;
  riskPct: number;
  daysLeft: number | null; // open trade only
  currentStop: number | null; // open trade only
  unrealizedR: number | null; // open trade only, at the last close
}

export interface SideSnapshot {
  side: Side;
  state: SweepState;
  step: 0 | 1 | 2 | 3 | 4; // furthest step passed: IDLE 0, SWEPT 1, HOLDING 2, MOMENTUM_WATCH 3, SIGNAL/IN_TRADE 4
  dayOfWindow: number | null; // SWEPT: sessions since the sweep (0 = sweep bar) of dispWindow; HOLDING: closes held of holdBars; MOMENTUM_WATCH: sessions since D of momWindow
  windowLength: number | null;
  nextDeadline: string | null; // the date the current step must pass by (may be an estimate past the last bar)
  nearestPool: Pool | null; // nearest unswept pool on this side for the next session
  nearestPoolDistanceAtr: number | null; // |last close − pool| / atr
  floor: number | null; // long: nearestPool − sweepDepthAtr × atr; short: the ceiling
  setup: Setup | null; // in-progress / today's signal / failed-today setup
  checklist: ChecklistStep[];
  plan: SidePlan;
  openTrade: Trade | null;
  dataError: string | null;
}

export interface ChartPool extends Pool {
  distanceAtr: number; // |last close − price| / atr
  nearest: boolean; // nearest on its side ("pool below" / "pool above")
}

export interface SeriesPoint {
  date: string;
  value: number | null;
}

/** Everything the symbol page renders. All numbers come from the engine; the UI computes nothing. */
export interface SymbolSnapshot {
  symbol: string;
  asOf: string; // last bar date
  nextSessionDate: string; // the session the checklist numbers are for
  lastClose: number;
  atr: number; // ATR(14) at the last bar = atr_prev for the next session
  avgVol: number; // mean volume of the last volAvgLen sessions = avg_vol for the next session
  macdHist: number;
  sma200: number | null;
  long: SideSnapshot;
  short: SideSnapshot;
  pools: ChartPool[]; // unswept pools within poolChartAtr ATR of the last close, both sides
  chartBars: SweepBar[]; // last chartSessions bars
  markers: Marker[]; // markers whose date is inside the chart window
  sma200Series: SeriesPoint[]; // aligned with chartBars
  volThresholdSeries: SeriesPoint[]; // dispRvol × avg_vol[t], aligned with chartBars
  headline: string; // ASD-STE100 sentence(s)
  funnel: { long: Funnel; short: Funnel };
  params: SweepParams;
}

/** Engine state at the last bar for one side. */
export interface SideCurrent {
  state: Exclude<SweepState, "DATA_ERROR">;
  setup: Setup | null; // in-progress or signal-on-last-bar setup
  openTrade: Trade | null;
}

export interface EngineResult {
  setups: Setup[]; // every setup, both sides, ordered by sweep index then side
  trades: Trade[]; // closed trades only, ordered by entry index
  openTrades: Trade[]; // still open at the last bar (0..2, one per side at most)
  skippedTrades: Trade[]; // signals whose entry open gapped through the stop (R ≤ 0)
  funnel: { long: Funnel; short: Funnel };
  markers: Marker[];
  current: { long: SideCurrent; short: SideCurrent };
  lastIndex: number;
}
