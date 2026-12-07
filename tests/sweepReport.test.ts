import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_COST_PARAMS } from "../src/lib/sweep/apiTypes.ts";
import { prepareSweep, runSweepEngine } from "../src/lib/sweep/engine.ts";
import {
  bootstrapMeanCI,
  breakdowns,
  buildSymbolBacktest,
  buyAndHold,
  computeStats,
  legsNetR,
  maxDrawdownOfSum,
  maxDrawdownPctCompounded,
  median,
  mulberry32,
  netEntryPrice,
  netExitPrice,
  randomEntryBaseline,
  sideVerdict,
  symbolVerdict,
  toTradeRows,
} from "../src/lib/sweep/report.ts";
import { DEFAULT_SWEEP_PARAMS, type SweepBar, type Trade } from "../src/lib/sweep/types.ts";
import type { BacktestTradeRow } from "../src/lib/sweep/apiTypes.ts";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

// --- costs ---------------------------------------------------------------------------------------

test("costs: entry and exit slippage go against the trader on both sides", () => {
  close(netEntryPrice("long", 100), 100.05);
  close(netEntryPrice("short", 100), 99.95);
  close(netExitPrice("long", { price: 110, reason: "target", atOpen: false }), 110 * (1 - 0.0005));
  close(netExitPrice("short", { price: 90, reason: "target", atOpen: false }), 90 * (1 + 0.0005));
  // Stop, breakeven and gap exits pay the extra 10 bps.
  close(netExitPrice("long", { price: 95, reason: "stop", atOpen: false }), 95 * (1 - 0.0015));
  close(netExitPrice("long", { price: 100, reason: "breakeven", atOpen: false }), 100 * (1 - 0.0015));
  close(netExitPrice("long", { price: 94, reason: "time", atOpen: true }), 94 * (1 - 0.0015));
  // ×2 doubles every bps.
  close(netExitPrice("long", { price: 95, reason: "stop", atOpen: false }, DEFAULT_COST_PARAMS, 2), 95 * (1 - 0.003));
});

test("costs: net R from legs; mult 0 is gross R", () => {
  const legs = [
    { fraction: 0.5, price: 110, reason: "partial" as const, atOpen: false },
    { fraction: 0.5, price: 120, reason: "target" as const, atOpen: false },
  ];
  close(legsNetR("long", 100, 10, legs, DEFAULT_COST_PARAMS, 0), 1.5);
  const e = 100.05;
  const net = (0.5 * (110 * 0.9995 - e) + 0.5 * (120 * 0.9995 - e)) / 10;
  close(legsNetR("long", 100, 10, legs), net);
  // Short mirror: entry 100, stop 110 → R 10; target at 80 = +2 R gross.
  close(legsNetR("short", 100, 10, [{ fraction: 1, price: 80, reason: "target", atOpen: false }], DEFAULT_COST_PARAMS, 0), 2);
  // Full stop-out costs more than −1 R.
  const stopR = legsNetR("long", 100, 10, [{ fraction: 1, price: 90, reason: "stop", atOpen: false }]);
  close(stopR, (90 * 0.9985 - 100.05) / 10);
  assert.ok(stopR < -1);
  // Commission per share, converted to R by the planned risk: entry + exit = 2 × 0.01 / 10.
  const withComm = { ...DEFAULT_COST_PARAMS, slippageBps: 0, stopSlippageBps: 0, commissionPerShare: 0.01 };
  close(legsNetR("long", 100, 10, [{ fraction: 1, price: 110, reason: "target", atOpen: false }], withComm), 1 - 0.002);
  // Open trade: the rest is marked at markPrice.
  close(legsNetR("long", 100, 10, [legs[0]], DEFAULT_COST_PARAMS, 0, 105), 0.5 + 0.25);
});

// --- stats ---------------------------------------------------------------------------------------

test("stats: count, win rate, avg/median, total, PF, drawdowns, days, exit reasons", () => {
  const rows = [
    { r: 2, daysHeld: 5, exitReason: "target" as const },
    { r: -1, daysHeld: 3, exitReason: "stop" as const },
    { r: -1, daysHeld: 2, exitReason: "stop" as const },
    { r: 0.5, daysHeld: 15, exitReason: "time" as const },
    { r: 0, daysHeld: 4, exitReason: "breakeven" as const },
  ];
  const s = computeStats(rows, { riskPct: 0.01 });
  assert.equal(s.trades, 5);
  assert.equal(s.wins, 2);
  close(s.winRate!, 0.4);
  close(s.avgR!, 0.1);
  close(s.medianR!, 0);
  close(s.totalR, 0.5);
  close(s.profitFactor!, 2.5 / 2);
  close(s.maxDrawdownR, 2); // 2 → 1 → 0
  close(s.maxDrawdownPct, 1 - 1.01 * 0.99 * 0.99 / 1.01);
  close(s.avgDaysHeld!, 29 / 5);
  assert.deepEqual(s.exitReasons, { stop: 2, breakeven: 1, target: 1, time: 1 });
  assert.ok(s.avgRCI90 && s.avgRCI90.low <= 0.1 && s.avgRCI90.high >= 0.1);

  const empty = computeStats([]);
  assert.equal(empty.trades, 0);
  assert.equal(empty.avgR, null);
  assert.equal(empty.profitFactor, null);
  assert.equal(empty.avgRCI90, null);
  assert.equal(computeStats([{ r: 1, daysHeld: 1, exitReason: "target" }]).profitFactor, null, "no losses → PF null");
});

test("stats: helpers", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(maxDrawdownOfSum([1, 1, -3, 1, -1]), 3 + 0); // peak 2 → −1 (3), → 0 → −1 (3)
  assert.equal(maxDrawdownOfSum([-1, -1]), 2, "drawdown counts from 0");
  close(maxDrawdownPctCompounded([-1, -1], 0.5), 0.75);
});

test("bootstrap: seeded and deterministic; the interval contains the mean", () => {
  const rnd = mulberry32(7);
  const xs = Array.from({ length: 200 }, () => rnd() * 4 - 1.5);
  const a = bootstrapMeanCI(xs, { seed: 1 });
  const b = bootstrapMeanCI(xs, { seed: 1 });
  assert.deepEqual(a, b);
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  assert.ok(a!.low < m && m < a!.high);
  assert.notDeepEqual(bootstrapMeanCI(xs, { seed: 2 }), a);
  assert.equal(bootstrapMeanCI([1]), null);
});

// --- breakdowns ----------------------------------------------------------------------------------

function row(p: Partial<BacktestTradeRow>): BacktestTradeRow {
  return {
    id: "x", symbol: "AAA", side: "long", sweepDate: "", signalDate: "", entryDate: "2020-01-02", entry: 10, stop: 9, target: 12,
    targetType: "fallback", partialDone: false, exitDate: "2020-01-10", exitPrice: 10, exitReason: "time", daysHeld: 5,
    grossR: 0, netR: 0, netR2x: 0, trend: "above", ...p,
  };
}

test("breakdowns: by year, by trend, in-sample 2016–2020 vs out-of-sample 2021+", () => {
  const rows = [
    row({ entryDate: "2019-05-01", exitDate: "2019-05-20", netR: 1, grossR: 1.1, netR2x: 0.9 }),
    row({ entryDate: "2020-12-30", exitDate: "2021-01-15", netR: -1, trend: "below" }),
    row({ entryDate: "2021-01-04", exitDate: "2021-01-20", netR: 2, trend: null }),
  ];
  const b = breakdowns(rows);
  assert.deepEqual(b.byYear.map((y) => [y.year, y.stats.trades]), [[2019, 1], [2020, 1], [2021, 1]]);
  assert.equal(b.inSample.trades, 2);
  assert.equal(b.outOfSample.trades, 1);
  assert.equal(b.byTrend.above.trades, 1);
  assert.equal(b.byTrend.below.trades, 1);
  assert.equal(b.byTrend.unknown.trades, 1);
  close(b.statsGross.totalR, 1.1);
  close(b.statsCosts2x.totalR, 0.9);
});

// --- baselines -----------------------------------------------------------------------------------

function bars(closes: number[], start = Date.UTC(2020, 0, 1)): SweepBar[] {
  return closes.map((c, i) => ({
    date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
    open: c, high: c * 1.01, low: c * 0.99, close: c, volume: 1000,
  }));
}

test("buy and hold: total return from the start date; total-return closes win when given", () => {
  const b = bars([10, 11, 12, 15]);
  const bh = buyAndHold(b, b[1].date);
  close(bh.totalReturnPct!, (15 / 11 - 1) * 100);
  assert.equal(bh.dividendsIncluded, false);
  const tr = b.map((x) => ({ date: x.date, close: x.close * 2 }));
  tr[tr.length - 1].close = 40;
  const bh2 = buyAndHold(b, b[0].date, tr);
  close(bh2.totalReturnPct!, 100);
  assert.equal(bh2.dividendsIncluded, true);
});

test("random entry: deterministic, same trade count, finite results", () => {
  const rnd = mulberry32(3);
  let p = 50;
  const b = bars(Array.from({ length: 400 }, () => (p *= 1 + (rnd() - 0.5) * 0.04)));
  const atrPrev = [NaN, ...b.map((x) => x.close * 0.02)];
  const t = { side: "long", status: "closed", risk: 2, riskAtr: 1.5, entry: 50, target: 54 } as Trade;
  const params = { partialR: 1, timeStopBars: 15, scanStart: 260 };
  const a = randomEntryBaseline([{ bars: b, atrPrev, trades: [t, t, t], side: "long" }], params, 0.1, { runs: 200, seed: 9 });
  const a2 = randomEntryBaseline([{ bars: b, atrPrev, trades: [t, t, t], side: "long" }], params, 0.1, { runs: 200, seed: 9 });
  assert.deepEqual(a, a2);
  assert.equal(a.tradesPerRun, 3);
  assert.equal(a.runs, 200);
  assert.ok(Number.isFinite(a.meanAvgR!) && a.p5AvgR! <= a.p95AvgR!);
  assert.ok(a.realPercentile! >= 0 && a.realPercentile! <= 100);
  // Halted (flat, zero-ATR) stretches are never drawn.
  const flat = atrPrev.map((v, i) => (i < 400 ? 0 : v));
  const f = randomEntryBaseline([{ bars: b, atrPrev: flat, trades: [t], side: "long" }], params, null, { runs: 50, seed: 1 });
  assert.equal(f.tradesPerRun, 0);
});

// --- verdict -------------------------------------------------------------------------------------

test("verdict: never says edge below 100 pooled trades", () => {
  const s = computeStats(Array.from({ length: 60 }, (_, i) => ({ r: i % 3 === 0 ? -1 : 1.5, daysHeld: 5, exitReason: "target" as const })));
  const rand = { runs: 1000, tradesPerRun: 60, meanAvgR: 0, p5AvgR: -0.1, p95AvgR: 0.1, realPercentile: 99.9 };
  const lines = sideVerdict("long", s, rand, 60).join(" ");
  assert.doesNotMatch(lines, /edge/i);
  const sym = symbolVerdict("AAA", s, computeStats([]), rand, null).join(" ");
  assert.match(sym, /not enough to prove an edge/);
  assert.doesNotMatch(sym.replace("not enough to prove an edge", ""), /edge/i);
});

// --- MSFT fixture end to end ---------------------------------------------------------------------

const FIXTURE = new URL("./fixtures/msft_daily.json", import.meta.url);
const HAVE_MSFT = existsSync(FIXTURE);
test("MSFT report: gross R matches the spec's trade table; costs lower every trade", { skip: HAVE_MSFT ? false : "fixture missing" }, () => {
  const b: SweepBar[] = JSON.parse(readFileSync(FIXTURE, "utf8"));
  const ctx = prepareSweep(b, DEFAULT_SWEEP_PARAMS);
  const engine = runSweepEngine(b, DEFAULT_SWEEP_PARAMS, ctx);
  const dp = { ...DEFAULT_SWEEP_PARAMS, displacementOnly: true };
  const rep = buildSymbolBacktest({
    symbol: "MSFT", bars: b, params: DEFAULT_SWEEP_PARAMS, engine,
    displacementEngine: runSweepEngine(b, dp, prepareSweep(b, dp)), ctx, randomRuns: 100,
  });
  const rows = toTradeRows("MSFT", engine.trades);
  const spec: Record<string, number> = { "2018-02-14": 1.1, "2022-02-01": -0.85, "2022-08-01": 0, "2026-07-02": -0.08, "2020-09-09": -0.11, "2026-11-12": 1.05 };
  for (const [date, r] of Object.entries(spec)) {
    const t = rows.find((x) => x.entryDate === date);
    assert.ok(t, `trade entering ${date}`);
    close(Math.round(t.grossR * 100) / 100, r, 1e-9);
  }
  for (const r of rows) assert.ok(r.netR < r.grossR && r.netR2x < r.netR);
  assert.equal(rep.long.stats.trades + rep.short.stats.trades, rows.length);
  assert.equal(rep.long.funnel.sweepDays, 228);
  assert.ok(rep.baselines.long.displacementOnly.trades >= rep.long.stats.trades);
  assert.ok(rep.baselines.buyAndHold.totalReturnPct! > 0);
  assert.ok(rep.verdict.some((l) => /not enough to prove an edge/.test(l)));
});
