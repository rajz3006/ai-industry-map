// Pool detection. The engine works in a "side view": the long view is the raw bars, the short
// view negates every price (lo' = −high, hi' = −low, open' = −open, close' = −close, hist' = −hist).
// The long-side rules run unchanged on either view, so the short side is an exact mirror by
// construction. A real price p is sign · v for a view value v.
//
// Pools for bar t use bars before t only.

import type { Pool, Side, SweepBar, SweepParams } from "./types.ts";

export interface SideView {
  side: Side;
  sign: 1 | -1;
  lo: number[];
  hi: number[];
  op: number[];
  cl: number[];
  hist: number[];
}

export interface ViewPool {
  v: number; // view-space level (real price = sign · v)
  type: Pool["type"];
  formedIndex: number;
}

export function makeView(bars: SweepBar[], hist: number[], side: Side): SideView {
  if (side === "long") {
    return {
      side,
      sign: 1,
      lo: bars.map((b) => b.low),
      hi: bars.map((b) => b.high),
      op: bars.map((b) => b.open),
      cl: bars.map((b) => b.close),
      hist: hist.slice(),
    };
  }
  return {
    side,
    sign: -1,
    lo: bars.map((b) => -b.high),
    hi: bars.map((b) => -b.low),
    op: bars.map((b) => -b.open),
    cl: bars.map((b) => -b.close),
    hist: hist.map((h) => -h),
  };
}

/** Day number (days since 1970-01-01) of a YYYY-MM-DD date. */
export function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** Calendar-week key: the day number of the Monday of the date's week (weeks run Monday–Sunday). */
export function weekKey(date: string): number {
  const dn = dayNumber(date);
  const dow = (dn + 4) % 7; // 0 = Sunday (1970-01-01 was a Thursday)
  return dn - ((dow + 6) % 7);
}

/** swing[i] = lo[i] is strictly lower than the k bars on each side. */
export function swingFlags(lo: number[], k: number): boolean[] {
  const out = new Array<boolean>(lo.length).fill(false);
  for (let i = k; i + k < lo.length; i++) {
    let ok = true;
    for (let j = i - k; j <= i + k && ok; j++) if (j !== i && !(lo[i] < lo[j])) ok = false;
    out[i] = ok;
  }
  return out;
}

const CENT = 0.01 - 1e-9;

export interface PoolFinder {
  /** View-space pools for bar t (t may be n: the next session, with weekKeyAtT for its date). */
  at(side: Side, t: number, weekKeyAtT?: number): ViewPool[];
  view(side: Side): SideView;
  weekKeys: number[];
}

export function makePoolFinder(bars: SweepBar[], hist: number[], params: SweepParams): PoolFinder {
  const views = { long: makeView(bars, hist, "long"), short: makeView(bars, hist, "short") };
  const swings = {
    long: swingFlags(views.long.lo, params.swingK),
    short: swingFlags(views.short.lo, params.swingK),
  };
  const weekKeys = bars.map((b) => weekKey(b.date));

  function at(side: Side, t: number, weekKeyAtT?: number): ViewPool[] {
    const view = views[side];
    const lo = view.lo;
    const out: ViewPool[] = [];
    const add = (p: ViewPool) => {
      for (const q of out) if (Math.abs(q.v - p.v) < CENT) return;
      out.push(p);
    };

    // Prior-week low (view space), dropped if a bar earlier in the current week traded below it.
    if (params.usePriorWeek && t > 0) {
      const cur = t < bars.length ? weekKeys[t] : (weekKeyAtT ?? weekKeys[bars.length - 1]);
      let j = t - 1;
      let curWeekMin = Infinity;
      while (j >= 0 && weekKeys[j] >= cur) {
        curWeekMin = Math.min(curWeekMin, lo[j]);
        j--;
      }
      if (j >= 0) {
        const pk = weekKeys[j];
        let minV = Infinity;
        let minIdx = -1;
        for (let i = j; i >= 0 && weekKeys[i] === pk; i--) {
          if (lo[i] <= minV) {
            minV = lo[i];
            minIdx = i; // earliest bar that made the week's low
          }
        }
        if (!(curWeekMin < minV)) add({ v: minV, type: "prior_week", formedIndex: minIdx });
      }
    }

    // Unswept swing lows in the lookback, newest first.
    const k = params.swingK;
    const lower = Math.max(t - params.poolLookback, k);
    let runMin = Infinity; // min lo over (i, t−1]
    for (let i = t - 1; i >= lower; i--) {
      if (i <= t - 1 - k && swings[side][i] && !(runMin < lo[i])) {
        add({ v: lo[i], type: "swing", formedIndex: i });
      }
      if (lo[i] < runMin) runMin = lo[i];
    }
    return out;
  }

  return { at, view: (side) => views[side], weekKeys };
}

export function toPool(p: ViewPool, view: SideView, bars: SweepBar[]): Pool {
  return {
    price: view.sign * p.v,
    type: p.type,
    formedDate: bars[p.formedIndex].date,
    side: view.side,
  };
}
