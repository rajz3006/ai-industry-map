// Backtest reports for the sweep strategy: costs, stats, breakdowns, baselines and the verdict.
// Pure functions over engine output — no I/O — so `node --test` can load them directly.
// Spec: docs/SWEEP_STRATEGY_SPEC.md, "Backtest requirements".

import { makeView } from "./pools.ts";
import { simulateFills } from "./simulate.ts";
import type { SweepContext } from "./engine.ts";
import type { EngineResult, ExitReason, Funnel, Side, SweepBar, SweepParams, Trade, TradeLeg } from "./types.ts";
import type {
  BacktestTradeRow,
  BuyAndHoldBaseline,
  CostParams,
  RandomEntryBaseline,
  SideBacktest,
  SideBaselines,
  SymbolBacktestReport,
  TradeStats,
  YearStats,
} from "./apiTypes.ts";
import { DEFAULT_COST_PARAMS } from "./apiTypes.ts";

/** First entry year of the out-of-sample block. The in-sample block is 2016–2020 (data starts 2016-01-04). */
export const OUT_OF_SAMPLE_START = "2021-01-01";
/** Pooled trades needed before any text may call the result an edge. */
export const MIN_TRADES_FOR_EDGE = 100;
export const DEFAULT_BOOTSTRAP_RESAMPLES = 2_000;
export const DEFAULT_RANDOM_RUNS = 1_000;
const DEFAULT_SEED = 20_161_204;

// ---------------------------------------------------------------------------
// Seeded RNG
// ---------------------------------------------------------------------------

/** mulberry32: a small, fast, seeded PRNG. Returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable 32-bit hash of a string (FNV-1a), to derive per-symbol seeds. */
export function hashSeed(text: string, base = DEFAULT_SEED): number {
  let h = (2166136261 ^ base) >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h;
}

// ---------------------------------------------------------------------------
// Costs
// ---------------------------------------------------------------------------

interface CostLeg {
  fraction: number;
  price: number;
  reason: TradeLeg["reason"];
  atOpen: boolean;
}

/** True for a fill that gets the extra stop slippage: stop and breakeven exits, and any exit at a gapped open. */
export function isStopLikeLeg(leg: Pick<CostLeg, "reason" | "atOpen">): boolean {
  return leg.atOpen || leg.reason === "stop" || leg.reason === "breakeven";
}

/** Entry fill after slippage (worse for the trader): long pays up, short sells lower. */
export function netEntryPrice(side: Side, entry: number, costs: CostParams = DEFAULT_COST_PARAMS, mult = 1): number {
  const sign = side === "long" ? 1 : -1;
  return entry * (1 + (sign * costs.slippageBps * mult) / 10_000);
}

/** Exit fill after slippage (worse for the trader), with the extra stop slippage on stop and gap exits. */
export function netExitPrice(side: Side, leg: Pick<CostLeg, "price" | "reason" | "atOpen">, costs: CostParams = DEFAULT_COST_PARAMS, mult = 1): number {
  const sign = side === "long" ? 1 : -1;
  const bps = (costs.slippageBps + (isStopLikeLeg(leg) ? costs.stopSlippageBps : 0)) * mult;
  return leg.price * (1 - (sign * bps) / 10_000);
}

/**
 * Net R of a trade from its legs: fills after slippage, commission per share on the entry and
 * on each exit, divided by the planned risk |E − S| (gross). mult = 0 gives gross R; 2 doubles costs.
 * Legs that do not add up to 1 (open trades) leave the rest out; pass `markPrice` to mark it.
 */
export function legsNetR(
  side: Side,
  entry: number,
  risk: number,
  legs: readonly CostLeg[],
  costs: CostParams = DEFAULT_COST_PARAMS,
  mult = 1,
  markPrice: number | null = null,
): number {
  if (!(risk > 0)) return 0;
  const sign = side === "long" ? 1 : -1;
  const eFill = netEntryPrice(side, entry, costs, mult);
  let r = 0;
  let filled = 0;
  for (const leg of legs) {
    const xFill = netExitPrice(side, leg, costs, mult);
    r += (leg.fraction * sign * (xFill - eFill)) / risk;
    filled += leg.fraction;
  }
  const comm = costs.commissionPerShare * mult;
  r -= (comm * (1 + filled)) / risk; // per share: all shares on entry, each exited fraction on its exit
  if (markPrice !== null && filled < 1 - 1e-9) {
    r += ((1 - filled) * sign * (markPrice - eFill)) / risk;
  }
  return r;
}

/** Net R of an engine trade (closed trades; open trades are marked at their rMultiple's close if given). */
export function tradeNetR(trade: Pick<Trade, "side" | "entry" | "risk" | "legs">, costs: CostParams = DEFAULT_COST_PARAMS, mult = 1): number {
  return legsNetR(trade.side, trade.entry, trade.risk, trade.legs, costs, mult);
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

export interface StatInput {
  r: number;
  daysHeld: number;
  exitReason: ExitReason;
}

export interface StatOptions {
  /** Fraction of equity risked per trade for the percent drawdown (spec default 0.005). */
  riskPct?: number;
  seed?: number;
  resamples?: number;
}

export function emptyExitReasons(): Record<ExitReason, number> {
  return { stop: 0, breakeven: 0, target: 0, time: 0 };
}

function mean(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/** Median of a non-empty list. */
export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Linear-interpolated percentile (p in 0..1) of a sorted list. */
export function percentileSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 1) return sorted[0];
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Bootstrap confidence interval on the mean (seeded, deterministic). null for fewer than 2 values. */
export function bootstrapMeanCI(
  values: readonly number[],
  opts: { seed?: number; resamples?: number; level?: number } = {},
): { low: number; high: number } | null {
  const n = values.length;
  if (n < 2 || (opts.resamples ?? 1) <= 0) return null;
  const rnd = mulberry32(opts.seed ?? DEFAULT_SEED);
  const B = opts.resamples ?? DEFAULT_BOOTSTRAP_RESAMPLES;
  const level = opts.level ?? 0.9;
  const means = new Float64Array(B);
  for (let b = 0; b < B; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += values[Math.floor(rnd() * n)];
    means[b] = s / n;
  }
  const sorted = Array.from(means).sort((a, b) => a - b);
  const tail = (1 - level) / 2;
  return { low: percentileSorted(sorted, tail), high: percentileSorted(sorted, 1 - tail) };
}

/** Largest peak-to-trough fall of the running sum (positive number; 0 when it never falls). Peak starts at 0. */
export function maxDrawdownOfSum(rs: readonly number[]): number {
  let cum = 0;
  let peak = 0;
  let dd = 0;
  for (const r of rs) {
    cum += r;
    if (cum > peak) peak = cum;
    if (peak - cum > dd) dd = peak - cum;
  }
  return dd;
}

/** Largest fall (0–1) of an equity curve that risks riskPct of equity on each trade, compounding. */
export function maxDrawdownPctCompounded(rs: readonly number[], riskPct: number): number {
  let eq = 1;
  let peak = 1;
  let dd = 0;
  for (const r of rs) {
    eq *= Math.max(0, 1 + riskPct * r);
    if (eq > peak) peak = eq;
    if (peak > 0 && (peak - eq) / peak > dd) dd = (peak - eq) / peak;
  }
  return dd;
}

/** Stats for a list of trades in time order (exit order for drawdowns). */
export function computeStats(rows: readonly StatInput[], opts: StatOptions = {}): TradeStats {
  const n = rows.length;
  const exitReasons = emptyExitReasons();
  for (const r of rows) exitReasons[r.exitReason]++;
  if (n === 0) {
    return {
      trades: 0,
      wins: 0,
      winRate: null,
      avgR: null,
      medianR: null,
      totalR: 0,
      profitFactor: null,
      maxDrawdownR: 0,
      maxDrawdownPct: 0,
      avgDaysHeld: null,
      exitReasons,
      avgRCI90: null,
    };
  }
  const rs = rows.map((r) => r.r);
  let gains = 0;
  let losses = 0;
  let wins = 0;
  for (const r of rs) {
    if (r > 0) {
      gains += r;
      wins++;
    } else losses -= r;
  }
  const totalR = gains - losses;
  return {
    trades: n,
    wins,
    winRate: wins / n,
    avgR: totalR / n,
    medianR: median(rs),
    totalR,
    profitFactor: losses > 0 ? gains / losses : null,
    maxDrawdownR: maxDrawdownOfSum(rs),
    maxDrawdownPct: maxDrawdownPctCompounded(rs, opts.riskPct ?? 0.005),
    avgDaysHeld: mean(rows.map((r) => r.daysHeld)),
    exitReasons,
    avgRCI90: bootstrapMeanCI(rs, { seed: opts.seed, resamples: opts.resamples }),
  };
}

// ---------------------------------------------------------------------------
// Trade rows and breakdowns
// ---------------------------------------------------------------------------

/** Closed engine trades → report rows (gross, costs ×1, costs ×2). */
export function toTradeRows(symbol: string, trades: readonly Trade[], costs: CostParams = DEFAULT_COST_PARAMS): BacktestTradeRow[] {
  const out: BacktestTradeRow[] = [];
  for (const t of trades) {
    if (t.status !== "closed" || t.exitDate === null || t.exitPrice === null || t.exitReason === null) continue;
    out.push({
      id: `${symbol}:${t.id}`,
      symbol,
      side: t.side,
      sweepDate: t.sweepDate,
      signalDate: t.signalDate,
      entryDate: t.entryDate,
      entry: t.entry,
      stop: t.stop,
      target: t.target,
      targetType: t.targetType,
      partialDone: t.partialDone,
      exitDate: t.exitDate,
      exitPrice: t.exitPrice,
      exitReason: t.exitReason,
      daysHeld: t.daysHeld ?? 0,
      grossR: tradeNetR(t, costs, 0),
      netR: tradeNetR(t, costs, 1),
      netR2x: tradeNetR(t, costs, 2),
      trend: t.trend,
    });
  }
  return out;
}

/** Sort rows by exit date, then entry date, then symbol (drawdown order). */
export function sortByExit<T extends Pick<BacktestTradeRow, "exitDate" | "entryDate" | "symbol">>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) => a.exitDate.localeCompare(b.exitDate) || a.entryDate.localeCompare(b.entryDate) || a.symbol.localeCompare(b.symbol),
  );
}

type RKey = "netR" | "grossR" | "netR2x";

function statsOf(rows: readonly BacktestTradeRow[], key: RKey, opts: StatOptions): TradeStats {
  return computeStats(
    rows.map((r) => ({ r: r[key], daysHeld: r.daysHeld, exitReason: r.exitReason })),
    opts,
  );
}

export interface Breakdowns {
  stats: TradeStats;
  statsGross: TradeStats;
  statsCosts2x: TradeStats;
  byYear: YearStats[];
  byTrend: { above: TradeStats; below: TradeStats; unknown: TradeStats };
  inSample: TradeStats;
  outOfSample: TradeStats;
}

/** Every stats block the reports show, for one side's rows (any order; sorted by exit here). */
export function breakdowns(rowsIn: readonly BacktestTradeRow[], opts: StatOptions = {}): Breakdowns {
  const rows = sortByExit(rowsIn);
  const years = new Map<number, BacktestTradeRow[]>();
  for (const r of rows) {
    const y = Number(r.entryDate.slice(0, 4));
    let list = years.get(y);
    if (!list) years.set(y, (list = []));
    list.push(r);
  }
  return {
    stats: statsOf(rows, "netR", opts),
    statsGross: statsOf(rows, "grossR", opts),
    statsCosts2x: statsOf(rows, "netR2x", opts),
    byYear: [...years.entries()].sort((a, b) => a[0] - b[0]).map(([year, list]) => ({ year, stats: statsOf(list, "netR", opts) })),
    byTrend: {
      above: statsOf(rows.filter((r) => r.trend === "above"), "netR", opts),
      below: statsOf(rows.filter((r) => r.trend === "below"), "netR", opts),
      unknown: statsOf(rows.filter((r) => r.trend === null), "netR", opts),
    },
    inSample: statsOf(rows.filter((r) => r.entryDate < OUT_OF_SAMPLE_START), "netR", opts),
    outOfSample: statsOf(rows.filter((r) => r.entryDate >= OUT_OF_SAMPLE_START), "netR", opts),
  };
}

export function sideBacktest(side: Side, rows: readonly BacktestTradeRow[], funnel: Funnel, opts: StatOptions = {}): SideBacktest {
  const own = rows.filter((r) => r.side === side);
  return { side, ...breakdowns(own, opts), funnel, trades: sortByExit(own) };
}

export function sumFunnels(funnels: readonly Funnel[]): Funnel {
  const out: Funnel = { sweepDays: 0, sweeps: 0, displacements: 0, holds: 0, momentumSignals: 0, entries: 0 };
  for (const f of funnels) {
    out.sweepDays += f.sweepDays;
    out.sweeps += f.sweeps;
    out.displacements += f.displacements;
    out.holds += f.holds;
    out.momentumSignals += f.momentumSignals;
    out.entries += f.entries;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Baselines
// ---------------------------------------------------------------------------

/**
 * Buy and hold from `startDate` (first bar on or after it) to the last bar. Uses total-return
 * closes (dividends in) when given and they cover the dates, else split-adjusted closes.
 */
export function buyAndHold(
  bars: readonly SweepBar[],
  startDate: string,
  totalReturnCloses: readonly { date: string; close: number }[] | null = null,
): BuyAndHoldBaseline {
  const series =
    totalReturnCloses && totalReturnCloses.length > 1 ? totalReturnCloses : bars.map((b) => ({ date: b.date, close: b.close }));
  const dividendsIncluded = series === totalReturnCloses;
  const first = series.find((p) => p.date >= startDate);
  const last = series[series.length - 1];
  if (!first || !last || !(first.close > 0)) {
    return { startDate, endDate: last?.date ?? startDate, totalReturnPct: null, dividendsIncluded };
  }
  return {
    startDate: first.date,
    endDate: last.date,
    totalReturnPct: (last.close / first.close - 1) * 100,
    dividendsIncluded,
  };
}

/** What the random-entry baseline needs from one symbol. */
export interface RandomEntryInput {
  bars: readonly SweepBar[];
  /** ind.atrPrev from the engine context (atrPrev[t] = ATR known before bar t). */
  atrPrev: readonly number[];
  /** The real closed trades of one side on this symbol. */
  trades: readonly Trade[];
  side: Side;
}

/**
 * Random entry: each run draws, for every real trade, a random entry bar on the same symbol and
 * side, keeps that trade's stop width (in ATR) and target distance (in R), and runs the same
 * fill rules (stop, half at +partialR R, breakeven, target, time stop). Net of costs ×1.
 * Entries are drawn from bars where the time stop exists in the data, so every random trade closes,
 * and only where the ATR is usable (halted or filler stretches are left out).
 */
export function randomEntryBaseline(
  inputs: readonly RandomEntryInput[],
  params: Pick<SweepParams, "partialR" | "timeStopBars" | "scanStart">,
  realAvgR: number | null,
  opts: { costs?: CostParams; runs?: number; seed?: number } = {},
): RandomEntryBaseline {
  const runs = opts.runs ?? DEFAULT_RANDOM_RUNS;
  const costs = opts.costs ?? DEFAULT_COST_PARAMS;
  const rnd = mulberry32(opts.seed ?? DEFAULT_SEED);
  type Prepared = {
    view: ReturnType<typeof makeView>;
    atrPrev: readonly number[];
    side: Side;
    valid: number[]; // entry bars with a usable ATR (≥ 0.2% of the open) and volume on the bar before
    trades: { riskAtr: number; targetR: number }[];
  };
  const prepared: Prepared[] = [];
  let tradesPerRun = 0;
  for (const inp of inputs) {
    const trades = inp.trades
      .filter((t) => t.status === "closed" && t.risk > 0)
      .map((t) => ({ riskAtr: t.riskAtr, targetR: Math.abs(t.target - t.entry) / t.risk }))
      .filter((t) => Number.isFinite(t.riskAtr) && t.riskAtr > 0 && Number.isFinite(t.targetR));
    if (trades.length === 0) continue;
    const n = inp.bars.length;
    const lo = Math.max(params.scanStart + 1, 1);
    const hi = n - 1 - params.timeStopBars;
    // Halted or filler stretches (flat bars, zero volume) give a near-zero ATR and a meaningless R.
    const valid: number[] = [];
    for (let e = lo; e <= hi; e++) {
      const atr = inp.atrPrev[e - 1];
      if (Number.isFinite(atr) && atr >= 0.002 * inp.bars[e].open && inp.bars[e - 1].volume > 0) valid.push(e);
    }
    if (valid.length === 0) continue;
    prepared.push({ view: makeView(inp.bars as SweepBar[], new Array(n).fill(0), inp.side), atrPrev: inp.atrPrev, side: inp.side, valid, trades });
    tradesPerRun += trades.length;
  }
  if (tradesPerRun === 0) {
    return { runs, tradesPerRun: 0, meanAvgR: null, p5AvgR: null, p95AvgR: null, realPercentile: null };
  }
  const avgs = new Float64Array(runs);
  for (let run = 0; run < runs; run++) {
    let sum = 0;
    for (const p of prepared) {
      const sign = p.side === "long" ? 1 : -1;
      for (const t of p.trades) {
        const e = p.valid[Math.floor(rnd() * p.valid.length)];
        const entryV = p.view.op[e];
        const riskPts = t.riskAtr * p.atrPrev[e - 1];
        const stopV = entryV - riskPts;
        const targetV = entryV + t.targetR * riskPts;
        const fill = simulateFills(p.view, e, entryV, stopV, targetV, params);
        const legs = fill.legs.map((l) => ({ fraction: l.fraction, price: sign * l.price, reason: l.reason, atOpen: l.atOpen }));
        sum += legsNetR(p.side, sign * entryV, riskPts, legs, costs, 1, sign * p.view.cl[fill.lastIndex]);
      }
    }
    avgs[run] = sum / tradesPerRun;
  }
  const sorted = Array.from(avgs).sort((a, b) => a - b);
  let below = 0;
  if (realAvgR !== null) for (const a of sorted) if (a < realAvgR) below++;
  return {
    runs,
    tradesPerRun,
    meanAvgR: mean(sorted),
    p5AvgR: percentileSorted(sorted, 0.05),
    p95AvgR: percentileSorted(sorted, 0.95),
    realPercentile: realAvgR === null ? null : (below / runs) * 100,
  };
}

// ---------------------------------------------------------------------------
// Verdict text (ASD-STE100: short, active sentences; one idea per sentence)
// ---------------------------------------------------------------------------

export function fmtR(r: number | null): string {
  if (r === null || !Number.isFinite(r)) return "n/a";
  const v = Math.round(r * 100) / 100;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)} R`;
}

function sideName(side: Side): string {
  return side === "long" ? "long" : "short";
}

/** Verdict lines for one side. `pooledTrades` decides whether the word "edge" may appear. */
export function sideVerdict(
  side: Side,
  stats: TradeStats,
  random: RandomEntryBaseline | null,
  pooledTrades: number,
): string[] {
  const out: string[] = [];
  const name = sideName(side);
  if (stats.trades === 0) {
    out.push(`The ${name} side made no trades.`);
    return out;
  }
  out.push(
    `The ${name} side made ${stats.trades} ${stats.trades === 1 ? "trade" : "trades"}. The average result after costs was ${fmtR(stats.avgR)}.`,
  );
  if (stats.avgRCI90) {
    out.push(`In 90% of random resamples of these trades, the average was between ${fmtR(stats.avgRCI90.low)} and ${fmtR(stats.avgRCI90.high)}.`);
    if (stats.avgRCI90.low <= 0 && stats.avgRCI90.high >= 0) out.push("This range includes 0. So the result does not prove an edge.");
  }
  if (random && random.realPercentile !== null) {
    out.push(`In ${Math.round(100 - random.realPercentile)}% of ${random.runs.toLocaleString("en-US")} runs, random entries did better than this result.`);
  }
  if (pooledTrades >= MIN_TRADES_FOR_EDGE && stats.trades >= MIN_TRADES_FOR_EDGE) {
    const strong = stats.avgRCI90 !== null && stats.avgRCI90.low > 0 && (random?.realPercentile ?? 0) >= 95;
    out.push(strong ? "The strategy can have an edge. Test it with paper trades first." : "This test does not show an edge.");
  }
  return out;
}

/** Verdict for a single-symbol report: never an edge claim (one symbol cannot reach 100 pooled trades on its own result). */
export function symbolVerdict(symbol: string, long: TradeStats, short: TradeStats, rl: RandomEntryBaseline | null, rs: RandomEntryBaseline | null): string[] {
  const total = long.trades + short.trades;
  const out = [...sideVerdict("long", long, rl, 0), ...sideVerdict("short", short, rs, 0)];
  out.push(
    total < MIN_TRADES_FOR_EDGE
      ? `${symbol} has ${total} ${total === 1 ? "trade" : "trades"}. That is not enough to prove an edge. Use the results for all stocks to decide.`
      : "Use the results for all stocks to decide, not the result of one stock.",
  );
  return out;
}

// ---------------------------------------------------------------------------
// One symbol's report
// ---------------------------------------------------------------------------

export interface SymbolReportInput {
  symbol: string;
  bars: readonly SweepBar[];
  params: SweepParams;
  engine: EngineResult;
  /** Engine run with displacementOnly: true on the same bars. */
  displacementEngine: EngineResult;
  ctx: Pick<SweepContext, "ind">;
  totalReturnCloses?: readonly { date: string; close: number }[] | null;
  costs?: CostParams;
  randomRuns?: number;
  seed?: number;
}

export function buildSymbolBacktest(input: SymbolReportInput): SymbolBacktestReport {
  const { symbol, bars, params, engine, displacementEngine } = input;
  const costs = input.costs ?? DEFAULT_COST_PARAMS;
  const seed = input.seed ?? hashSeed(symbol);
  const statOpts: StatOptions = { riskPct: params.riskPct, seed };
  const rows = toTradeRows(symbol, engine.trades, costs);
  const long = sideBacktest("long", rows, engine.funnel.long, statOpts);
  const short = sideBacktest("short", rows, engine.funnel.short, statOpts);
  const dispRows = toTradeRows(symbol, displacementEngine.trades, costs);
  const from = bars[Math.min(Math.max(params.scanStart, 0), bars.length - 1)]?.date ?? "";
  const to = bars[bars.length - 1]?.date ?? "";

  const sideBase = (side: Side, real: SideBacktest, k: number): SideBaselines => ({
    displacementOnly: computeStats(
      sortByExit(dispRows.filter((r) => r.side === side)).map((r) => ({ r: r.netR, daysHeld: r.daysHeld, exitReason: r.exitReason })),
      statOpts,
    ),
    randomEntry: randomEntryBaseline(
      [{ bars, atrPrev: input.ctx.ind.atrPrev, trades: engine.trades.filter((t) => t.side === side), side }],
      params,
      real.stats.avgR,
      { costs, runs: input.randomRuns, seed: seed + k },
    ),
  });
  const longBase = sideBase("long", long, 1);
  const shortBase = sideBase("short", short, 2);
  return {
    symbol,
    from,
    to,
    costs,
    long,
    short,
    baselines: {
      buyAndHold: buyAndHold(bars, from, input.totalReturnCloses ?? null),
      long: longBase,
      short: shortBase,
    },
    verdict: symbolVerdict(symbol, long.stats, short.stats, longBase.randomEntry, shortBase.randomEntry),
  };
}
