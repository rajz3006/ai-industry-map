// R4: type-A (displacement) signal events 2021-01-01 .. 2026-12-04, same logic as backtest.ts
// (evalLongSetup copied verbatim, one event per symbol per signal bar, earliest sweep wins).
// Writes data/events-2021-2026.json. Checks that the 2026 subset equals data/events.json (type A).
import { readFileSync, writeFileSync } from "node:fs";
import { prepareSweep, displacementCheck, type SweepContext } from "../../../src/lib/sweep/engine.ts";
import { unpackBars } from "../../../src/lib/sweep/data.ts";
import { DEFAULT_SWEEP_PARAMS, type SweepBar, type SweepParams } from "../../../src/lib/sweep/types.ts";

const DIR = new URL("./", import.meta.url).pathname;
const START = "2021-01-01", END = "2026-12-04";
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const P = DEFAULT_SWEEP_PARAMS;

function evalD(ctx: SweepContext, s: number, params: SweepParams) {
  const { ind, pools } = ctx;
  const { lo, hi, op, cl } = pools.view("long");
  const vol = ctx.bars.map((b) => b.volume);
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
    if (c.pass) return { s, D: k, X, dispRvol: c.rvol as number };
  }
  return null;
}

const events: any[] = [];
for (const sym of uni.symbols as string[]) {
  if (!uni.universe[sym].check.ok) continue;
  const bars: SweepBar[] = unpackBars(uni.universe[sym].packed);
  if (bars.length <= P.scanStart + 1) continue;
  const ctx = prepareSweep(bars, P);
  const n = bars.length;
  const seen = new Set<number>();
  for (let s = Math.max(P.scanStart, 1); s < n; s++) {
    const e = evalD(ctx, s, P);
    if (!e) continue;
    const idx = e.D, date = bars[idx].date;
    if (date < START || date > END || seen.has(idx)) continue;
    seen.add(idx);
    if (idx + 1 >= n) continue;
    const atr = ctx.ind.atrPrev[idx];
    const stop = e.X - P.stopBufferAtr * atr;
    events.push({ type: "A", symbol: sym, sweepDate: bars[e.s].date, signalDate: date, signalIndex: idx, entryDate: bars[idx + 1].date,
      entryIndex: idx + 1, signalClose: bars[idx].close, sweepExtreme: e.X, atr, riskAtr: (bars[idx].close - stop) / atr, dispRvol: e.dispRvol });
  }
}
// Note: s ascending per symbol, so the first sweep reaching a displacement bar wins (as backtest.ts).
const ref = JSON.parse(readFileSync(DIR + "data/events.json", "utf8")).filter((e: any) => e.type === "A");
const mine = events.filter((e) => e.signalDate >= "2026-01-02");
const key = (e: any) => `${e.symbol}|${e.signalDate}|${e.sweepDate}|${e.riskAtr.toFixed(9)}|${e.dispRvol.toFixed(9)}`;
const a = new Set(ref.map(key)), b = new Set(mine.map(key));
const diff = [...a].filter((k) => !b.has(k)).concat([...b].filter((k) => !a.has(k)));
console.log("2026 check: ref", ref.length, "mine", mine.length, "diff", diff.length, diff.slice(0, 5));
const byYear: Record<string, number> = {};
for (const e of events) byYear[e.signalDate.slice(0, 4)] = (byYear[e.signalDate.slice(0, 4)] ?? 0) + 1;
console.log("per year", byYear);
writeFileSync(DIR + "data/events-2021-2026.json", JSON.stringify(events));
