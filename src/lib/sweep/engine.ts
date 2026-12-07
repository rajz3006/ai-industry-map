// The sweep rule engine: one pure function that the scanner (snapshot.ts) and the backtester
// both call, so live and backtest results cannot drift apart. Spec: docs/SWEEP_STRATEGY_SPEC.md,
// "Per-symbol state machine" and "Signals, orders and exits".
//
// The long and short machines are independent. Each runs the long-side rules on its own side
// view (pools.ts), so the short side is an exact mirror.

import { computeSweepIndicators, type SweepIndicators } from "./indicators.ts";
import { makePoolFinder, toPool, type PoolFinder, type SideView, type ViewPool } from "./pools.ts";
import { simulateFills } from "./simulate.ts";
import { DEFAULT_SWEEP_PARAMS } from "./types.ts";
import type {
  EngineResult,
  FailReason,
  Funnel,
  Marker,
  MarkerLetter,
  Setup,
  Side,
  SideCurrent,
  Step,
  SweepBar,
  SweepParams,
  SweepState,
  Trade,
  TradeLeg,
} from "./types.ts";

/** Indicators + pool finder for one bar series. Build once, share between engine and snapshot. */
export interface SweepContext {
  bars: SweepBar[];
  params: SweepParams;
  ind: SweepIndicators;
  pools: PoolFinder;
}

export function prepareSweep(bars: SweepBar[], params: SweepParams = DEFAULT_SWEEP_PARAMS): SweepContext {
  const ind = computeSweepIndicators(bars, params);
  return { bars, params, ind, pools: makePoolFinder(bars, ind.hist, params) };
}

export interface DisplacementCheck {
  rangeAtr: number; // (high − low) / atr_prev
  closeLocation: number; // 0..1 from the low (view space: from the high for shorts)
  rvol: number; // volume / avg_vol
  range: boolean; // 1. high − low ≥ dispRangeAtr × atr_prev
  closeZone: boolean; // 2. close location ≥ 1 − closeZone
  volume: boolean; // 3. volume ≥ dispRvol × avg_vol
  beyondLevel: boolean; // 4. close > L (long) / close < L (short)
  bodyDirection: boolean; // 5. close > open (long) / close < open (short)
  pass: boolean;
}

/** The five displacement checks on one bar, in view space (long rules). */
export function displacementCheck(
  bar: { open: number; high: number; low: number; close: number; volume: number },
  level: number,
  atrPrev: number,
  avgVol: number,
  params: Pick<SweepParams, "dispRangeAtr" | "closeZone" | "dispRvol">,
): DisplacementCheck {
  const range = bar.high - bar.low;
  const closeLocation = range > 0 ? (bar.close - bar.low) / range : 0;
  const c = {
    rangeAtr: range / atrPrev,
    closeLocation,
    rvol: bar.volume / avgVol,
    range: range >= params.dispRangeAtr * atrPrev,
    closeZone: range > 0 && closeLocation >= 1 - params.closeZone,
    volume: bar.volume >= params.dispRvol * avgVol,
    beyondLevel: bar.close > level,
    bodyDirection: bar.close > bar.open,
    pass: false,
  };
  c.pass = c.range && c.closeZone && c.volume && c.beyondLevel && c.bodyDirection;
  return c;
}

function emptyFunnel(): Funnel {
  return { sweepDays: 0, sweeps: 0, displacements: 0, holds: 0, momentumSignals: 0, entries: 0 };
}

interface SetupRun {
  setup: Setup;
  lastIndex: number; // last bar the setup examined
  holdIndexes: number[];
  sweepExtremeV: number; // view space
  levelV: number;
}

interface SideRun {
  setups: Setup[];
  trades: Trade[]; // all statuses
  funnel: Funnel;
  markers: Marker[];
  current: SideCurrent;
}

function runSide(ctx: SweepContext, side: Side): SideRun {
  const { bars, params, ind, pools } = ctx;
  const view: SideView = pools.view(side);
  const sign = view.sign;
  const real = (v: number) => sign * v;
  const n = bars.length;
  const { lo, hi, op, cl, hist } = view;
  const volume = bars.map((b) => b.volume);
  const vbar = (k: number) => ({ open: op[k], high: hi[k], low: lo[k], close: cl[k], volume: volume[k] });

  const setups: Setup[] = [];
  const trades: Trade[] = [];
  const markers: Marker[] = [];
  const funnel = emptyFunnel();
  let current: SideCurrent = { state: "IDLE", setup: null, openTrade: null };

  /** Step 1 on bar s: the lowest swept pool (view space), or null. */
  function sweptPool(s: number): ViewPool | null {
    const a = ind.atrPrev[s];
    if (!(a > 0)) return null;
    const maxDepth = params.sweepDepthAtr * a;
    let pool: ViewPool | null = null;
    for (const p of pools.at(side, s)) {
      if (lo[s] < p.v && p.v - lo[s] <= maxDepth && (pool === null || p.v < pool.v)) pool = p;
    }
    return pool;
  }

  function trySetup(s: number): SetupRun | null {
    const pool = sweptPool(s);
    if (pool === null) return null;
    const a = ind.atrPrev[s];
    const maxDepth = params.sweepDepthAtr * a;
    const L = pool.v;
    let X = lo[s];
    const setup: Setup = {
      id: `${side}-${bars[s].date}`,
      side,
      outcome: "in_progress",
      stateAtEnd: null,
      sweepDate: bars[s].date,
      sweepIndex: s,
      pool: toPool(pool, view, bars),
      level: real(L),
      sweepExtreme: real(X),
      atrAtSweep: a,
      displacementDate: null,
      displacementIndex: null,
      dispRangeAtr: null,
      closeLocationPct: null,
      dispRvol: null,
      holdDates: [],
      signalDate: null,
      signalIndex: null,
      failedStep: null,
      failReason: null,
      failDate: null,
    };
    const run: SetupRun = { setup, lastIndex: s, holdIndexes: [], sweepExtremeV: X, levelV: L };
    const finish = (k: number) => {
      run.lastIndex = k;
      run.sweepExtremeV = X;
      setup.sweepExtreme = real(X);
      return run;
    };
    const fail = (step: Step, reason: FailReason, k: number) => {
      setup.outcome = "failed";
      setup.failedStep = step;
      setup.failReason = reason;
      setup.failDate = bars[k].date;
      return finish(k);
    };
    const pending = (state: SweepState) => {
      setup.stateAtEnd = state;
      return finish(n - 1);
    };

    // Step 2: displacement on bar k in s .. s + dispWindow.
    let D = -1;
    for (let k = s; k <= s + params.dispWindow; k++) {
      if (k >= n) return pending("SWEPT");
      if (lo[k] < X) X = lo[k];
      if (L - X > maxDepth) return fail(2, "breakdown", k);
      const c = displacementCheck(vbar(k), L, ind.atrPrev[k], ind.avgVol[k], params);
      if (c.pass) {
        D = k;
        setup.displacementDate = bars[k].date;
        setup.displacementIndex = k;
        setup.dispRangeAtr = c.rangeAtr;
        setup.closeLocationPct = c.closeLocation * 100;
        setup.dispRvol = c.rvol;
        break;
      }
    }
    if (D < 0) return fail(2, "no_displacement", Math.min(s + params.dispWindow, n - 1));

    const signalAt = (m: number) => {
      setup.outcome = "signal";
      setup.signalDate = bars[m].date;
      setup.signalIndex = m;
      return finish(m);
    };
    if (params.displacementOnly) return signalAt(D);

    // Step 3: reclaim and hold.
    for (let j = D + 1; j <= D + params.holdBars; j++) {
      if (j >= n) return pending("HOLDING");
      if (!(cl[j] > L)) return fail(3, "hold_failed", j);
      setup.holdDates.push(bars[j].date);
      run.holdIndexes.push(j);
    }

    // Step 4: momentum on bar m in D + holdBars .. D + momWindow.
    let maxHigh = -Infinity;
    for (let j = D; j < Math.max(D + params.holdBars, D + 1); j++) maxHigh = Math.max(maxHigh, hi[j]);
    for (let m = Math.max(D + params.holdBars, D + 1); m <= D + params.momWindow; m++) {
      if (m >= n) return pending("MOMENTUM_WATCH");
      if (!(cl[m] > L)) return fail(4, "lost_level", m);
      if (cl[m] > maxHigh && hist[m] > hist[m - 1]) return signalAt(m);
      maxHigh = Math.max(maxHigh, hi[m]);
    }
    return fail(4, "expired", Math.min(D + params.momWindow, n - 1));
  }

  function setupMarkers(run: SetupRun) {
    const s = run.setup;
    const failed = s.failedStep ?? undefined;
    const push = (index: number, letter: MarkerLetter) => {
      const m: Marker = { date: bars[index].date, index, side, letter, setupId: s.id };
      if (failed !== undefined) m.failed = failed;
      markers.push(m);
    };
    push(s.sweepIndex, "S");
    if (s.displacementIndex !== null) push(s.displacementIndex, "D");
    for (const h of run.holdIndexes) push(h, "H");
    if (s.signalIndex !== null && !params.displacementOnly) push(s.signalIndex, "M");
  }

  let t = Math.max(params.scanStart, 1);
  let frontier = -1; // last bar examined by earlier setups and trades
  while (t < n) {
    const run = trySetup(t);
    if (run === null) {
      t++;
      continue;
    }
    const setup = run.setup;
    setups.push(setup);
    funnel.sweeps++;
    if (setup.displacementIndex !== null) funnel.displacements++;
    // Holds passed: every hold close was pushed (a failing or not-yet-printed close is not).
    if (setup.displacementIndex !== null && !params.displacementOnly && run.holdIndexes.length === params.holdBars) {
      funnel.holds++;
    }

    if (setup.outcome === "signal" && !params.allowRetroactiveSignals && (setup.signalIndex as number) < frontier) {
      setup.outcome = "failed";
      setup.failedStep = 4;
      setup.failReason = "stale";
      setup.failDate = bars[frontier].date;
      setup.signalDate = null;
      setup.signalIndex = null;
    }
    setupMarkers(run);

    if (setup.outcome === "in_progress") {
      current = { state: setup.stateAtEnd as SideCurrent["state"], setup, openTrade: null };
      break;
    }
    if (setup.outcome === "failed") {
      frontier = Math.max(frontier, run.lastIndex);
      t = setup.sweepIndex + 1;
      continue;
    }

    // Signal on bar m.
    funnel.momentumSignals++;
    const m = setup.signalIndex as number;
    frontier = Math.max(frontier, m);
    if (m === n - 1) {
      current = { state: "SIGNAL", setup, openTrade: null };
      break;
    }
    const trade = openTrade(ctx, view, run, m);
    trades.push(trade);
    if (trade.status === "gap_skipped") {
      t = m + 1;
      continue;
    }
    funnel.entries++;
    markers.push({ date: trade.entryDate, index: trade.entryIndex, side, letter: "E", setupId: setup.id });
    if (trade.status === "open") {
      current = { state: "IN_TRADE", setup, openTrade: trade };
      break;
    }
    const exitIdx = trade.exitIndex as number;
    const letter: MarkerLetter =
      trade.exitReason === "target" ? "T" : trade.exitReason === "stop" ? "X" : trade.exitReason === "breakeven" ? "B" : "Z";
    markers.push({ date: bars[exitIdx].date, index: exitIdx, side, letter, setupId: setup.id });
    frontier = Math.max(frontier, exitIdx);
    t = exitIdx + 1;
  }

  for (let s = Math.max(params.scanStart, 1); s < n; s++) if (sweptPool(s) !== null) funnel.sweepDays++;

  return { setups, trades, funnel, markers, current };
}

/** Builds and simulates the trade for a signal on bar m (m + 1 must exist). */
function openTrade(ctx: SweepContext, view: SideView, run: SetupRun, m: number): Trade {
  const { bars, params, ind, pools } = ctx;
  const side = view.side;
  const sign = view.sign;
  const real = (v: number) => sign * v;
  const setup = run.setup;
  const e = m + 1;
  const atrM = ind.atrPrev[m];
  const E = view.op[e];
  const S = run.sweepExtremeV - params.stopBufferAtr * atrM;
  const R = E - S;
  const sma = ind.sma[m];
  const signalClose = bars[m].close;
  const base: Trade = {
    id: setup.id,
    setupId: setup.id,
    side,
    status: "gap_skipped",
    sweepDate: setup.sweepDate,
    signalDate: bars[m].date,
    signalIndex: m,
    entryDate: bars[e].date,
    entryIndex: e,
    entry: real(E),
    stop: real(S),
    risk: R,
    riskAtr: R / atrM,
    dispRvol: setup.dispRvol,
    partialLevel: real(E + params.partialR * R),
    partialDone: false,
    partialDate: null,
    partialPrice: null,
    target: real(E + params.fallbackTargetR * R),
    targetType: "fallback",
    targetPool: null,
    timeStopDate: e + params.timeStopBars < bars.length ? bars[e + params.timeStopBars].date : null,
    exitDate: null,
    exitIndex: null,
    exitPrice: null,
    exitReason: null,
    legs: [],
    rMultiple: null,
    daysHeld: null,
    gapSkipped: true,
    signalClose,
    sma200AtSignal: Number.isFinite(sma) ? sma : null,
    trend: Number.isFinite(sma) ? (signalClose > sma ? "above" : "below") : null,
    currentStop: null,
    daysLeft: null,
  };
  if (!(R > 0)) return base;

  // Target: nearest unswept opposite-side pool beyond E, at least minTargetR × R away (pools before e).
  const opp: Side = side === "long" ? "short" : "long";
  const oppView = pools.view(opp);
  const minW = E + params.minTargetR * R;
  let best: ViewPool | null = null;
  let bestW = Infinity;
  for (const p of pools.at(opp, e)) {
    const w = -p.v; // opposite view value → this view
    if (w >= minW && w < bestW) {
      bestW = w;
      best = p;
    }
  }
  const targetV = best ? bestW : E + params.fallbackTargetR * R;

  const fill = simulateFills(view, e, E, S, targetV, params);
  const legs: TradeLeg[] = fill.legs.map((l) => ({
    fraction: l.fraction,
    date: bars[l.index].date,
    index: l.index,
    price: real(l.price),
    reason: l.reason,
    atOpen: l.atOpen,
  }));
  const partial = fill.legs.find((l) => l.reason === "partial");
  const lastLeg = fill.closed ? fill.legs[fill.legs.length - 1] : null;
  return {
    ...base,
    status: fill.closed ? "closed" : "open",
    gapSkipped: false,
    target: real(targetV),
    targetType: best ? "pool" : "fallback",
    targetPool: best ? toPool(best, oppView, bars) : null,
    partialDone: partial !== undefined,
    partialDate: partial ? bars[partial.index].date : null,
    partialPrice: partial ? real(partial.price) : null,
    exitDate: lastLeg ? bars[lastLeg.index].date : null,
    exitIndex: lastLeg ? lastLeg.index : null,
    exitPrice: lastLeg ? real(lastLeg.price) : null,
    exitReason: fill.exitReason,
    legs,
    rMultiple: fill.rMultiple,
    daysHeld: fill.lastIndex - e,
    currentStop: fill.closed ? null : real(fill.currentStop),
    daysLeft: fill.closed ? null : e + params.timeStopBars - (bars.length - 1),
  };
}

/**
 * Runs both side machines over the full history. Deterministic and pure: the same bars and
 * params always give the same result. Pass a context from prepareSweep() to reuse indicators.
 */
export function runSweepEngine(
  bars: SweepBar[],
  params: SweepParams = DEFAULT_SWEEP_PARAMS,
  ctx?: SweepContext,
): EngineResult {
  const c = ctx ?? prepareSweep(bars, params);
  const long = runSide(c, "long");
  const short = runSide(c, "short");
  const setups = [...long.setups, ...short.setups].sort(
    (a, b) => a.sweepIndex - b.sweepIndex || (a.side === b.side ? 0 : a.side === "long" ? -1 : 1),
  );
  const all = [...long.trades, ...short.trades].sort((a, b) => a.entryIndex - b.entryIndex);
  const markers = [...long.markers, ...short.markers].sort((a, b) => a.index - b.index);
  return {
    setups,
    trades: all.filter((t) => t.status === "closed"),
    openTrades: all.filter((t) => t.status === "open"),
    skippedTrades: all.filter((t) => t.status === "gap_skipped"),
    funnel: { long: long.funnel, short: short.funnel },
    markers,
    current: { long: long.current, short: short.current },
    lastIndex: bars.length - 1,
  };
}
