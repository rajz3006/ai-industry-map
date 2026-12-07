// Orchestration for /api/sweep: load bars → engine → snapshot → reports, cached per completed
// session. The list and the pooled report come from one pass over the universe and are cached
// in the shared cache (each well under its 512 KB value cap). A symbol's detail is computed on
// demand from its cached bars (one engine run is fast).
//
// Relative `.ts` imports and no `next/*`, so a plain-node script can time it.

import { allTickerRows, allUSSymbols } from "../../data/tickers.ts";
import { nodeById } from "../../data/industry-map.ts";
import { getOrLoad } from "../sharedCache.ts";
import { upstashEnv } from "../store/kv.ts";
import { lastCompletedSession, nextTradingDay } from "./calendar.ts";
import { loadSweepBars, loadSymbolBars, loadTotalReturnCloses, SIP_HISTORY_START, type SymbolBars } from "./data.ts";
import { prepareSweep, runSweepEngine } from "./engine.ts";
import { buildPooledReport, type PooledSymbolInput } from "./portfolio.ts";
import { buildSymbolBacktest, computeStats, legsNetR, sortByExit, toTradeRows } from "./report.ts";
import { buildSymbolSnapshot } from "./snapshot.ts";
import { DEFAULT_SWEEP_PARAMS } from "./types.ts";
import type { SideSnapshot, SweepParams, SweepState, SymbolSnapshot } from "./types.ts";
import type {
  CostParams,
  SweepDataNote,
  SweepFlag,
  SweepListBacktestSummary,
  SweepListResponse,
  SweepListRow,
  SweepListSide,
  SweepPooledResponse,
  SweepSymbolResponse,
  BacktestTradeRow,
} from "./apiTypes.ts";
import { DEFAULT_COST_PARAMS } from "./apiTypes.ts";

const LIST_CACHE_PREFIX = "sweep:list:v5";
const POOLED_CACHE_PREFIX = "sweep:pooled:v5";
const FUTURE_SESSIONS = 40;

// ---------------------------------------------------------------------------
// Symbol metadata
// ---------------------------------------------------------------------------

/** Company name and map category (the node's layer, also the "sector" for the portfolio cap). */
export function symbolMeta(symbol: string): { name: string; category: string } {
  const row = allTickerRows.find((r) => r.isUS && r.symbol.toUpperCase() === symbol.toUpperCase());
  const node = row ? nodeById[row.nodeId] : undefined;
  return { name: node?.name ?? symbol, category: node?.layer ?? "Other" };
}

/** The sweep universe: every US symbol on the map (D3). */
export function sweepUniverse(): string[] {
  return [...new Set(allUSSymbols.map((s) => s.toUpperCase()))].sort();
}

/** Exchange sessions after `date` (holidays skipped), for deadlines and the plan's time stop. */
export function futureSessions(date: string, count = FUTURE_SESSIONS): string[] {
  const out: string[] = [];
  let d = date;
  for (let i = 0; i < count; i++) {
    d = nextTradingDay(d);
    out.push(d);
  }
  return out;
}

export function sweepDataNote(asOfSession: string): SweepDataNote {
  const survivorship = "The test uses only the stocks that are on the map today. Stocks that left the market are not in the test. So the results can look better than they are.";
  return {
    provider: "Alpaca",
    feed: "SIP",
    adjustment: "prices adjusted for splits, not for dividends",
    historyStart: SIP_HISTORY_START,
    asOfSession,
    survivorship,
    text: [
      `Data: Alpaca daily bars, SIP feed. Prices are adjusted for splits only. The last bar is ${asOfSession}.`,
      `The history starts on ${SIP_HISTORY_START}.`,
      "The rules were set before 2021. Data from 2016 to 2020 is the in-sample test. Data from 2021 and later is the out-of-sample test.",
      survivorship,
      "Each fill costs 5 basis points (0.05%). A stop exit or a gap exit costs 10 basis points more. There is no commission.",
      "The SIP volume is about 0.5% more than the reference data. On MSFT, this adds one short trade on 2020-03-03.",
      "The rules were set on MSFT only. They were not changed for other stocks.",
    ],
  };
}

// ---------------------------------------------------------------------------
// Per-symbol computation
// ---------------------------------------------------------------------------

interface SymbolRun {
  symbol: string;
  name: string;
  category: string;
  bars: SymbolBars;
  snapshot: SymbolSnapshot | null;
  pooled: PooledSymbolInput | null;
  rows: BacktestTradeRow[];
  openTradeR: number | null;
  error: string | null;
}

function runSymbol(sb: SymbolBars, params: SweepParams, costs: CostParams): SymbolRun {
  const { name, category } = symbolMeta(sb.symbol);
  const base = { symbol: sb.symbol, name, category, bars: sb };
  if (!sb.check.ok) return { ...base, snapshot: null, pooled: null, rows: [], openTradeR: null, error: sb.check.reason };
  const bars = sb.bars;
  if (bars.length <= params.scanStart + 1) {
    return { ...base, snapshot: null, pooled: null, rows: [], openTradeR: null, error: "The history is too short for the indicators." };
  }
  const ctx = prepareSweep(bars, params);
  const engine = runSweepEngine(bars, params, ctx);
  const dispParams = { ...params, displacementOnly: true };
  const dispEngine = runSweepEngine(bars, dispParams, prepareSweep(bars, dispParams));
  const last = bars[bars.length - 1];
  const future = futureSessions(last.date);
  const snapshot = buildSymbolSnapshot(sb.symbol, bars, params, {
    engine,
    ctx,
    nextSessionDate: future[0],
    futureSessionDates: future,
  });
  const rows = toTradeRows(sb.symbol, engine.trades, costs);
  let openTradeR: number | null = null;
  for (const t of engine.openTrades) {
    const r = legsNetR(t.side, t.entry, t.risk, t.legs, costs, 1, last.close);
    openTradeR = (openTradeR ?? 0) + r;
  }
  return {
    ...base,
    snapshot,
    rows,
    openTradeR,
    error: null,
    pooled: {
      symbol: sb.symbol,
      category,
      bars,
      atrPrev: ctx.ind.atrPrev,
      trades: engine.trades,
      openTrades: engine.openTrades,
      rows,
      displacementRows: toTradeRows(sb.symbol, dispEngine.trades, costs),
      funnel: engine.funnel,
    },
  };
}

// ---------------------------------------------------------------------------
// List rows
// ---------------------------------------------------------------------------

const FLAG_RANK: Record<SweepFlag, number> = { buy: 5, short: 5, "in-trade": 3, "in-progress": 2, waiting: 1, "data-error": 0 };

function sideFlag(state: SweepState, side: "long" | "short"): SweepFlag {
  switch (state) {
    case "SIGNAL":
      return side === "long" ? "buy" : "short";
    case "IN_TRADE":
      return "in-trade";
    case "SWEPT":
    case "HOLDING":
    case "MOMENTUM_WATCH":
      return "in-progress";
    case "DATA_ERROR":
      return "data-error";
    default:
      return "waiting";
  }
}

function listSide(s: SideSnapshot): SweepListSide {
  return {
    state: s.state,
    step: s.step,
    flag: sideFlag(s.state, s.side),
    nextDeadline: s.nextDeadline,
    nearestPool: s.nearestPool?.price ?? null,
    distanceAtr: s.nearestPoolDistanceAtr,
  };
}

function summary(rows: readonly BacktestTradeRow[]): SweepListBacktestSummary {
  const st = computeStats(sortByExit(rows).map((r) => ({ r: r.netR, daysHeld: r.daysHeld, exitReason: r.exitReason })), { resamples: 0 });
  return { trades: st.trades, winRate: st.winRate, avgR: st.avgR, totalR: st.totalR };
}

const ERROR_SIDE: SweepListSide = { state: "DATA_ERROR", step: 0, flag: "data-error", nextDeadline: null, nearestPool: null, distanceAtr: null };

export function toListRow(run: SymbolRun): SweepListRow {
  const empty = { trades: 0, winRate: null, avgR: null, totalR: 0 };
  if (!run.snapshot || run.error) {
    const lastBar = run.bars.bars[run.bars.bars.length - 1];
    return {
      symbol: run.symbol,
      name: run.name,
      category: run.category,
      lastClose: lastBar?.close ?? null,
      lastDate: lastBar?.date ?? null,
      atr: null,
      long: ERROR_SIDE,
      short: ERROR_SIDE,
      openTradeR: null,
      flag: "data-error",
      errorReason: run.error ?? "No data.",
      backtest: { long: empty, short: empty },
    };
  }
  const s = run.snapshot;
  const long = listSide(s.long);
  const short = listSide(s.short);
  const order: SweepFlag[] = ["buy", "short", "in-trade", "in-progress", "waiting"];
  const flag = order.find((f) => long.flag === f || short.flag === f) ?? "waiting";
  return {
    symbol: run.symbol,
    name: run.name,
    category: run.category,
    lastClose: s.lastClose,
    lastDate: s.asOf,
    atr: s.atr,
    long,
    short,
    openTradeR: run.openTradeR,
    flag,
    errorReason: null,
    backtest: {
      long: summary(run.rows.filter((r) => r.side === "long")),
      short: summary(run.rows.filter((r) => r.side === "short")),
    },
  };
}

/** Signals first, then furthest step on either side, then flag, then nearest pool; DATA_ERROR last. */
export function sortListRows(rows: readonly SweepListRow[]): SweepListRow[] {
  const minDist = (r: SweepListRow) => Math.min(r.long.distanceAtr ?? Infinity, r.short.distanceAtr ?? Infinity);
  return [...rows].sort((a, b) => {
    const ea = a.flag === "data-error" ? 1 : 0;
    const eb = b.flag === "data-error" ? 1 : 0;
    if (ea !== eb) return ea - eb;
    return (
      Math.max(b.long.step, b.short.step) - Math.max(a.long.step, a.short.step) ||
      FLAG_RANK[b.flag] - FLAG_RANK[a.flag] ||
      minDist(a) - minDist(b) ||
      a.symbol.localeCompare(b.symbol)
    );
  });
}

// ---------------------------------------------------------------------------
// Universe pass (list + pooled), cached
// ---------------------------------------------------------------------------

export interface SweepServiceOptions {
  now?: () => Date;
  params?: SweepParams;
  costs?: CostParams;
}

interface UniverseResult {
  list: SweepListResponse;
  pooled: SweepPooledResponse;
}

const inflight = new Map<string, Promise<UniverseResult>>();

async function computeUniverse(session: string, opts: SweepServiceOptions): Promise<UniverseResult> {
  const params = opts.params ?? DEFAULT_SWEEP_PARAMS;
  const costs = opts.costs ?? DEFAULT_COST_PARAMS;
  const symbols = sweepUniverse();
  const [bars, tr] = await Promise.all([
    loadSweepBars(symbols, { now: opts.now }),
    loadTotalReturnCloses(symbols, { now: opts.now }).catch(() => ({}) as Awaited<ReturnType<typeof loadTotalReturnCloses>>),
  ]);
  // Symbols whose provider batch failed (an outage): DATA_ERROR rows now, and a short cache life.
  const loadFailures = symbols.filter((s) => bars[s]?.loadFailed);
  const runs = symbols.map((s) => {
    const sb = bars[s] ?? { symbol: s, asOfSession: session, bars: [], check: { ok: false as const, reason: "No data." } };
    try {
      return runSymbol(sb, params, costs);
    } catch (err) {
      const { name, category } = symbolMeta(s);
      return { symbol: s, name, category, bars: sb, snapshot: null, pooled: null, rows: [], openTradeR: null, error: `The rule check failed: ${(err as Error).message}` };
    }
  });
  const asOfSession = Object.values(bars)[0]?.asOfSession ?? session;
  const generatedAt = new Date().toISOString();
  const dataNote = sweepDataNote(asOfSession);
  const list: SweepListResponse = {
    asOfSession,
    generatedAt,
    params,
    costs,
    rows: sortListRows(runs.map(toListRow)),
    dataNote,
    loadFailures,
  };
  const pooledInputs = runs.flatMap((r) => (r.pooled ? [r.pooled] : []));
  const pooled = buildPooledReport(pooledInputs, {
    params,
    costs,
    totalReturnCloses: tr,
    asOfSession,
    generatedAt,
    dataNote,
  });
  pooled.loadFailures = loadFailures;
  return { list, pooled };
}

function universeOnce(session: string, opts: SweepServiceOptions): Promise<UniverseResult> {
  let p = inflight.get(session);
  if (!p) {
    p = computeUniverse(session, opts).finally(() => {
      setTimeout(() => inflight.delete(session), 60_000);
    });
    inflight.set(session, p);
  }
  return p;
}

const TTL_MS = 24 * 3600_000; // keyed by session, so a new session is a new key
/** Cache life of a list/pooled result built while some price data failed to load: a short outage heals soon. */
export const DEGRADED_TTL_MS = 2 * 60_000;
export const degradedTtl = (v: { loadFailures?: string[] }) => (v.loadFailures?.length ? DEGRADED_TTL_MS : undefined);

/** Share list/pooled across instances only through Upstash (the local file KV rewrites one file per write; see data.ts). */
const kvShared = () => upstashEnv() !== null;

function isDefaultConfig(opts: SweepServiceOptions): boolean {
  return !opts.params && !opts.costs;
}

export async function getSweepList(opts: SweepServiceOptions = {}): Promise<SweepListResponse> {
  const session = lastCompletedSession((opts.now ?? (() => new Date()))());
  if (!isDefaultConfig(opts)) return (await computeUniverse(session, opts)).list;
  return (await getOrLoad(`${LIST_CACHE_PREFIX}:${session}`, TTL_MS, async () => (await universeOnce(session, opts)).list, { kv: kvShared(), ttlMsFor: degradedTtl })).value;
}

export async function getSweepPooled(opts: SweepServiceOptions = {}): Promise<SweepPooledResponse> {
  const session = lastCompletedSession((opts.now ?? (() => new Date()))());
  if (!isDefaultConfig(opts)) return (await computeUniverse(session, opts)).pooled;
  return (await getOrLoad(`${POOLED_CACHE_PREFIX}:${session}`, TTL_MS, async () => (await universeOnce(session, opts)).pooled, { kv: kvShared(), ttlMsFor: degradedTtl })).value;
}

/** One symbol's snapshot and full backtest (random entry 1,000 runs), computed on demand. */
export async function getSweepSymbol(symbol: string, opts: SweepServiceOptions = {}): Promise<SweepSymbolResponse> {
  const params = opts.params ?? DEFAULT_SWEEP_PARAMS;
  const costs = opts.costs ?? DEFAULT_COST_PARAMS;
  const [sb, tr] = await Promise.all([
    loadSymbolBars(symbol, { now: opts.now }),
    loadTotalReturnCloses([symbol], { now: opts.now }).catch(() => ({}) as Record<string, { date: string; close: number }[]>),
  ]);
  const { name, category } = symbolMeta(symbol);
  const base = { symbol, name, category, asOfSession: sb.asOfSession, generatedAt: new Date().toISOString(), dataNote: sweepDataNote(sb.asOfSession) };
  if (!sb.check.ok) return { ...base, snapshot: null, backtest: null, errorReason: sb.check.reason };
  const bars = sb.bars;
  if (bars.length <= params.scanStart + 1) {
    return { ...base, snapshot: null, backtest: null, errorReason: "The history is too short for the indicators." };
  }
  const ctx = prepareSweep(bars, params);
  const engine = runSweepEngine(bars, params, ctx);
  const dispParams = { ...params, displacementOnly: true };
  const displacementEngine = runSweepEngine(bars, dispParams, prepareSweep(bars, dispParams));
  const future = futureSessions(bars[bars.length - 1].date);
  const snapshot = buildSymbolSnapshot(symbol, bars, params, { engine, ctx, nextSessionDate: future[0], futureSessionDates: future });
  const backtest = buildSymbolBacktest({
    symbol,
    bars,
    params,
    engine,
    displacementEngine,
    ctx,
    totalReturnCloses: tr[symbol] ?? null,
    costs,
  });
  return { ...base, snapshot, backtest, errorReason: null };
}
