// Trade fills, in side-view space (see pools.ts: long rules on either view, so shorts mirror
// exactly). Gross prices only; costs and slippage belong to the report layer.
//
// Fill rules, checked in this order on each bar from the entry day on:
//   1. open at or through the stop → exit at the open
//   2. low touches the stop        → exit at the stop
//   3. high reaches E + partialR·R and the partial is not done → sell half there, stop to E
//   4. high reaches the target     → exit the rest at the target
// then, on bar entry + timeStopBars, anything left is sold at the close.

import type { ExitReason, SweepParams } from "./types.ts";
import type { SideView } from "./pools.ts";

export interface ViewLeg {
  fraction: number;
  index: number;
  price: number; // view space
  reason: "partial" | ExitReason;
  atOpen: boolean;
}

export interface FillResult {
  legs: ViewLeg[];
  closed: boolean;
  exitIndex: number | null;
  exitReason: ExitReason | null;
  partialIndex: number | null;
  currentStop: number; // view space; E after the partial
  rMultiple: number; // closed: realized; open: realized legs + rest marked at the last close
  lastIndex: number; // last bar examined
}

/**
 * Simulates one trade already known to have R = entry − stop > 0 (view space).
 * Exported for unit tests: pass a long view to test raw long-side behaviour.
 */
export function simulateFills(
  view: Pick<SideView, "op" | "hi" | "lo" | "cl">,
  entryIndex: number,
  entry: number,
  initialStop: number,
  target: number,
  params: Pick<SweepParams, "partialR" | "timeStopBars">,
): FillResult {
  const n = view.cl.length;
  const R = entry - initialStop;
  const partialLevel = entry + params.partialR * R;
  const timeIdx = entryIndex + params.timeStopBars;
  const lastIdx = Math.min(timeIdx, n - 1);
  const legs: ViewLeg[] = [];
  let stop = initialStop;
  let partialDone = false;
  let partialIndex: number | null = null;
  let exitIndex: number | null = null;
  let exitReason: ExitReason | null = null;
  const remaining = () => (partialDone ? 0.5 : 1);
  const stopReason = (): ExitReason => (partialDone ? "breakeven" : "stop");

  let j = entryIndex;
  for (; j <= lastIdx; j++) {
    if (view.op[j] <= stop) {
      exitReason = stopReason();
      legs.push({ fraction: remaining(), index: j, price: view.op[j], reason: exitReason, atOpen: true });
    } else if (view.lo[j] <= stop) {
      exitReason = stopReason();
      legs.push({ fraction: remaining(), index: j, price: stop, reason: exitReason, atOpen: false });
    } else {
      if (!partialDone && view.hi[j] >= partialLevel) {
        legs.push({ fraction: 0.5, index: j, price: partialLevel, reason: "partial", atOpen: false });
        partialDone = true;
        partialIndex = j;
        stop = entry;
      }
      if (view.hi[j] >= target) {
        exitReason = "target";
        legs.push({ fraction: remaining(), index: j, price: target, reason: "target", atOpen: false });
      }
    }
    if (exitReason === null && j === timeIdx) {
      exitReason = "time";
      legs.push({ fraction: remaining(), index: j, price: view.cl[j], reason: "time", atOpen: false });
    }
    if (exitReason !== null) {
      exitIndex = j;
      break;
    }
  }
  const lastExamined = exitIndex ?? lastIdx;
  let r = 0;
  let filled = 0;
  for (const leg of legs) {
    r += (leg.fraction * (leg.price - entry)) / R;
    filled += leg.fraction;
  }
  if (exitIndex === null && filled < 1) r += ((1 - filled) * (view.cl[lastExamined] - entry)) / R;
  return {
    legs,
    closed: exitIndex !== null,
    exitIndex,
    exitReason,
    partialIndex,
    currentStop: stop,
    rMultiple: r,
    lastIndex: lastExamined,
  };
}
