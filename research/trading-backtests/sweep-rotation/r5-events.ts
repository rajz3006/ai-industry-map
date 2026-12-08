// R5: type A and B signal events 2021-01-01 .. 2026-12-04. evalLongSetup copied from backtest.ts
// (one event per symbol per signal bar and type, earliest sweep wins). Writes data/events-ab-2021-2026.json
// and checks that the 2026 subset equals data/events.json (A and B).
import { readFileSync, writeFileSync } from "node:fs";
import { prepareSweep, displacementCheck, type SweepContext } from "../../../src/lib/sweep/engine.ts";
import { unpackBars } from "../../../src/lib/sweep/data.ts";
import { DEFAULT_SWEEP_PARAMS, type SweepBar, type SweepParams } from "../../../src/lib/sweep/types.ts";

const DIR = new URL("./", import.meta.url).pathname;
const START = "2021-01-01", END = "2026-12-04";
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const P = DEFAULT_SWEEP_PARAMS;

function evalLongSetup(ctx: SweepContext, s: number, params: SweepParams) {
  const { ind, pools } = ctx;
  const { lo, hi, op, cl, hist } = pools.view("long");
  const vol = ctx.bars.map((b) => b.volume);
  const n = ctx.bars.length;
  const a = ind.atrPrev[s];
  if (!(a > 0)) return null;
  const maxDepth = params.sweepDepthAtr * a;
  let L: number | null = null;
  for (const p of pools.at("long", s)) if (lo[s] < p.v && p.v - lo[s] <= maxDepth && (L === null || p.v < L)) L = p.v;
  if (L === null) return null;
  let X = lo[s];
  const r = { s, D: null as number | null, m: null as number | null, X, signal: false, dispRvol: 0 };
  let D = -1;
  for (let k = s; k <= s + params.dispWindow; k++) {
    if (k >= n) return (r.X = X), r;
    if (lo[k] < X) X = lo[k];
    if (L - X > maxDepth) return (r.X = X), r;
    const c = displacementCheck({ open: op[k], high: hi[k], low: lo[k], close: cl[k], volume: vol[k] }, L, ind.atrPrev[k], ind.avgVol[k], params);
    if (c.pass) { D = k; r.D = k; r.dispRvol = c.rvol as number; break; }
  }
  r.X = X;
  if (D < 0) return r;
  for (let j = D + 1; j <= D + params.holdBars; j++) { if (j >= n) return r; if (!(cl[j] > L)) return r; }
  let maxHigh = -Infinity;
  for (let j = D; j < Math.max(D + params.holdBars, D + 1); j++) maxHigh = Math.max(maxHigh, hi[j]);
  for (let m = Math.max(D + params.holdBars, D + 1); m <= D + params.momWindow; m++) {
    if (m >= n) return r;
    if (!(cl[m] > L)) return r;
    if (cl[m] > maxHigh && hist[m] > hist[m - 1]) return (r.signal = true), (r.m = m), r;
    maxHigh = Math.max(maxHigh, hi[m]);
  }
  return r;
}

const events: any[] = [];
for (const sym of uni.symbols as string[]) {
  if (!uni.universe[sym].check.ok) continue;
  const bars: SweepBar[] = unpackBars(uni.universe[sym].packed);
  if (bars.length <= P.scanStart + 1) continue;
  const ctx = prepareSweep(bars, P);
  const n = bars.length;
  const seen = new Set<string>();
  for (let s = Math.max(P.scanStart, 1); s < n; s++) {
    const e = evalLongSetup(ctx, s, P);
    if (!e) continue;
    const add = (type: "A" | "B", idx: number) => {
      const date = bars[idx].date;
      if (date < START || date > END || seen.has(type + idx)) return;
      seen.add(type + idx);
      if (idx + 1 >= n) return;
      const atr = ctx.ind.atrPrev[idx];
      const stop = e.X - P.stopBufferAtr * atr;
      events.push({ type, symbol: sym, sweepDate: bars[e.s].date, signalDate: date, entryDate: bars[idx + 1].date, signalClose: bars[idx].close,
        sweepExtreme: e.X, atr, riskAtr: (bars[idx].close - stop) / atr, dispRvol: e.dispRvol });
    };
    if (e.D !== null) add("A", e.D);
    if (e.signal && e.m !== null) add("B", e.m);
  }
}
const ref = JSON.parse(readFileSync(DIR + "data/events.json", "utf8"));
const mine = events.filter((e) => e.signalDate >= "2026-01-02");
const key = (e: any) => `${e.type}|${e.symbol}|${e.signalDate}|${e.sweepDate}|${e.riskAtr.toFixed(9)}|${e.dispRvol.toFixed(9)}`;
const a = new Set(ref.map(key)), b = new Set(mine.map(key));
console.log("2026 check: ref", ref.length, "mine", mine.length, "diff", [...a].filter((k) => !b.has(k)).length + [...b].filter((k) => !a.has(k)).length);
writeFileSync(DIR + "data/events-ab-2021-2026.json", JSON.stringify(events));
