// A-signal events for the "Durable rotation" bot: long side only. An A event is a sweep below a
// liquidity pool followed (within dispWindow bars) by a displacement bar that passes step 2; the
// signal is the displacement bar's close and the entry is the NEXT session's open.
//
// Production port of research/trading-backtests/sweep-rotation/r5-events.ts (type A only). That
// generator evaluates EVERY bar as a possible sweep on its own. The Sweep Setups engine
// (src/lib/sweep/engine.ts) does not: it runs one setup at a time and suppresses the setups that
// overlap an open one, so it finds fewer events and cannot be used here. The indicators, pools and
// the displacement check ARE shared with the engine (prepareSweep, displacementCheck).
//
// Rules (copied, not re-designed):
//   - for each bar s (from max(scanStart, 1)): L = the lowest pool level that bar s trades below
//     by at most sweepDepthAtr × ATR(prev); no such pool → no sweep at s.
//   - walk k = s .. s + dispWindow: track the lowest low X; give up if L − X > sweepDepthAtr × ATR(s);
//     the first k whose bar passes displacementCheck is the displacement bar D.
//   - one event per displacement bar: the EARLIEST sweep s that reaches D wins (its X sets riskAtr).
//   - riskAtr = (close(D) − (X − stopBufferAtr × atrPrev(D))) / atrPrev(D); dispRvol = volume / avgVol at D.
// The research dropped an event whose entry bar did not exist yet; here such an event is kept and
// its entry date is the next trading day (that is the live signal).
//
// Relative imports with `.ts` extensions and no `next/*` imports: runs under `node --test`.

import { nextTradingDay } from "../sweep/calendar.ts";
import { displacementCheck, prepareSweep, type SweepContext } from "../sweep/engine.ts";
import { DEFAULT_SWEEP_PARAMS, type SweepBar, type SweepParams } from "../sweep/types.ts";

export interface DurableEvent {
  type: "A";
  symbol: string;
  sweepDate: string;
  /** The displacement bar: the signal is known at this close. */
  signalDate: string;
  /** The session whose open the bot buys at. */
  entryDate: string;
  signalClose: number;
  sweepExtreme: number;
  atr: number;
  /** Rank key 1 (lower first): distance from the close to the structural stop, in ATR. */
  riskAtr: number;
  /** Rank key 2 (higher first): relative volume of the displacement bar. */
  dispRvol: number;
}

interface Hit {
  s: number;
  D: number;
  X: number;
  dispRvol: number;
}

/** The displacement bar reached from a sweep at bar s, or null (r4-events.ts `evalD`). */
function evalSweep(ctx: SweepContext, s: number, params: SweepParams, vol: number[]): Hit | null {
  const { ind, pools } = ctx;
  const { lo, hi, op, cl } = pools.view("long");
  const n = ctx.bars.length;
  const a = ind.atrPrev[s];
  if (!(a > 0)) return null;
  const maxDepth = params.sweepDepthAtr * a;
  let L: number | null = null;
  for (const p of pools.at("long", s)) if (lo[s] < p.v && p.v - lo[s] <= maxDepth && (L === null || p.v < L)) L = p.v;
  if (L === null) return null;
  let X = lo[s];
  for (let k = s; k <= s + params.dispWindow; k++) {
    if (k >= n) return null;
    if (lo[k] < X) X = lo[k];
    if (L - X > maxDepth) return null;
    const c = displacementCheck({ open: op[k], high: hi[k], low: lo[k], close: cl[k], volume: vol[k] }, L, ind.atrPrev[k], ind.avgVol[k], params);
    if (c.pass) return { s, D: k, X, dispRvol: c.rvol };
  }
  return null;
}

export interface EventOptions {
  /** Only signals on or after this date (inclusive). */
  from?: string;
  /** Only signals on or before this date (inclusive). */
  to?: string;
  params?: SweepParams;
}

/** Every A event of one symbol's completed-session bars, in signal order. */
export function durableEvents(symbol: string, bars: SweepBar[], opts: EventOptions = {}): DurableEvent[] {
  const P = opts.params ?? DEFAULT_SWEEP_PARAMS;
  const out: DurableEvent[] = [];
  const n = bars.length;
  if (n <= P.scanStart + 1) return out;
  const ctx = prepareSweep(bars, P);
  const vol = bars.map((b) => b.volume);
  const seen = new Set<number>();
  for (let s = Math.max(P.scanStart, 1); s < n; s++) {
    const e = evalSweep(ctx, s, P, vol);
    if (!e) continue;
    const idx = e.D;
    const date = bars[idx].date;
    if ((opts.from && date < opts.from) || (opts.to && date > opts.to) || seen.has(idx)) continue;
    seen.add(idx);
    const atr = ctx.ind.atrPrev[idx];
    const stop = e.X - P.stopBufferAtr * atr;
    out.push({
      type: "A",
      symbol,
      sweepDate: bars[e.s].date,
      signalDate: date,
      entryDate: idx + 1 < n ? bars[idx + 1].date : nextTradingDay(date),
      signalClose: bars[idx].close,
      sweepExtreme: e.X,
      atr,
      riskAtr: (bars[idx].close - stop) / atr,
      dispRvol: e.dispRvol,
    });
  }
  return out.sort((a, b) => (a.signalDate < b.signalDate ? -1 : a.signalDate > b.signalDate ? 1 : 0));
}

/** Rank used when several signals enter at the same open: riskAtr ↑, dispRvol ↓, symbol A→Z. */
export function rankEvents<T extends Pick<DurableEvent, "riskAtr" | "dispRvol" | "symbol">>(evs: readonly T[]): T[] {
  return [...evs].sort((a, b) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol));
}
