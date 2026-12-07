import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { displacementCheck, prepareSweep, runSweepEngine } from "../src/lib/sweep/engine.ts";
import { makePoolFinder, weekKey } from "../src/lib/sweep/pools.ts";
import { simulateFills } from "../src/lib/sweep/simulate.ts";
import { addWeekdays, buildSymbolSnapshot } from "../src/lib/sweep/snapshot.ts";
import { DEFAULT_SWEEP_PARAMS, type SweepBar, type SweepParams } from "../src/lib/sweep/types.ts";

const P = DEFAULT_SWEEP_PARAMS;
const r2 = (x: number | null | undefined) => Number((x as number).toFixed(2)) + 0; // + 0 turns -0 into 0

/** Weekday dates from Monday 2026-01-05. */
function dates(count: number, start = "2026-01-05"): string[] {
  const out = [start];
  while (out.length < count) out.push(addWeekdays(out[out.length - 1], 1));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Displacement checks at their exact boundaries (atr_prev 2, avg volume 1000, L = 101.5).
// ---------------------------------------------------------------------------------------------

const BASE = { open: 101, high: 103, low: 100, close: 102.25, volume: 1500 }; // range 3 = 1.5 × 2, close at 75%
const dcheck = (bar: typeof BASE, L = 101.5) => displacementCheck(bar, L, 2, 1000, P);

test("displacement: every check passes exactly at its boundary", () => {
  const c = dcheck(BASE);
  assert.equal(c.rangeAtr, 1.5);
  assert.equal(c.closeLocation, 0.75);
  assert.equal(c.rvol, 1.5);
  assert.deepEqual([c.range, c.closeZone, c.volume, c.beyondLevel, c.bodyDirection, c.pass], [true, true, true, true, true, true]);
});

test("displacement: range just under 1.5 × atr_prev fails check 1 only", () => {
  const c = dcheck({ ...BASE, low: 100.01 });
  assert.equal(c.range, false);
  assert.equal(c.pass, false);
});

test("displacement: close just under the top 25% fails check 2", () => {
  const c = dcheck({ ...BASE, close: 102.24 });
  assert.equal(c.closeZone, false);
  assert.equal(c.range && c.volume && c.beyondLevel && c.bodyDirection, true);
  assert.equal(c.pass, false);
});

test("displacement: volume just under 1.5 × average fails check 3", () => {
  const c = dcheck({ ...BASE, volume: 1499 });
  assert.equal(c.volume, false);
  assert.equal(c.pass, false);
});

test("displacement: a close exactly at L fails check 4", () => {
  const c = dcheck(BASE, 102.25);
  assert.equal(c.beyondLevel, false);
  assert.equal(c.range && c.closeZone && c.volume && c.bodyDirection, true);
  assert.equal(c.pass, false);
});

test("displacement: a close equal to the open fails check 5", () => {
  const c = dcheck({ ...BASE, open: 102.25 });
  assert.equal(c.bodyDirection, false);
  assert.equal(c.pass, false);
});

// ---------------------------------------------------------------------------------------------
// End-to-end on a hand-made series: flat bars with true range 2 (ATR exactly 2), volume 1000,
// a swing low at 98.5, a sweep, a displacement, two holds, a momentum signal, an entry.
// ---------------------------------------------------------------------------------------------

const E2E_PARAMS: SweepParams = { ...P, scanStart: 50, usePriorWeek: false };

function e2eBars(over: Record<number, Partial<SweepBar>> = {}): SweepBar[] {
  const ds = dates(70);
  const bars = ds.map((date) => ({ date, open: 100, high: 101, low: 99, close: 100, volume: 1000 }));
  const set = (i: number, b: Partial<SweepBar>) => Object.assign(bars[i], b);
  set(40, { high: 100.5, low: 98.5, close: 99.5 }); // swing low 98.5 (TR still 2)
  set(50, { high: 100, low: 98, close: 99 }); // sweep: 98 < 98.5, depth 0.5 ≤ 3
  set(51, { open: 99, high: 101, low: 98, close: 100.25, volume: 1500 }); // D: range 3 = 1.5 × 2, close at 75%
  set(52, { open: 100.25, high: 101, low: 100, close: 100.5 }); // hold 1
  set(53, { open: 100.5, high: 101, low: 100, close: 100.75 }); // hold 2
  set(54, { open: 100.75, high: 102, low: 100.5, close: 101.5 }); // momentum: close > 101
  set(55, { open: 101.5, high: 102, low: 101, close: 101.75 }); // entry
  for (let i = 56; i < 70; i++) set(i, { open: 101.75, high: 102.5, low: 101.25, close: 101.75 });
  for (const [i, b] of Object.entries(over)) set(Number(i), b);
  return bars;
}

test("engine: hand-made long setup passes all four steps and enters at the next open", () => {
  const bars = e2eBars();
  const ctx = prepareSweep(bars, E2E_PARAMS);
  assert.equal(ctx.ind.atrPrev[51], 2);
  assert.equal(ctx.ind.avgVol[51], 1000);
  const res = runSweepEngine(bars, E2E_PARAMS, ctx);
  const setup = res.setups.find((s) => s.side === "long" && s.sweepIndex === 50);
  assert.ok(setup);
  assert.equal(setup.level, 98.5);
  assert.equal(setup.pool.type, "swing");
  assert.equal(setup.pool.formedDate, bars[40].date);
  assert.equal(setup.displacementIndex, 51);
  assert.equal(setup.dispRangeAtr, 1.5);
  assert.deepEqual(setup.holdDates, [bars[52].date, bars[53].date]);
  assert.equal(setup.signalIndex, 54);
  const t = [...res.trades, ...res.openTrades][0];
  assert.equal(t.entryIndex, 55);
  assert.equal(t.entry, 101.5);
  assert.equal(t.stop, 98 - 0.1 * ctx.ind.atrPrev[54]);
  assert.equal(res.funnel.long.entries, 1);
  const letters = res.markers.filter((m) => m.setupId === setup.id).map((m) => m.letter);
  assert.deepEqual(letters.slice(0, 6), ["S", "D", "H", "H", "M", "E"]);
});

test("engine: range just under 1.5 × atr_prev on the only big bar → no displacement", () => {
  const res = runSweepEngine(e2eBars({ 51: { high: 100.99, close: 100.24 } }), E2E_PARAMS);
  const setup = res.setups.find((s) => s.sweepIndex === 50 && s.side === "long");
  assert.equal(setup?.displacementIndex, null);
  assert.equal(setup?.failReason, "no_displacement");
});

test("engine: displacement close exactly at L fails; a cent above passes", () => {
  const atL = runSweepEngine(e2eBars({ 51: { open: 97, high: 99.25, low: 96.25, close: 98.5 } }), E2E_PARAMS);
  assert.equal(atL.setups.find((s) => s.sweepIndex === 50 && s.side === "long")?.displacementIndex, null);
  const above = runSweepEngine(e2eBars({ 51: { open: 97, high: 99.25, low: 96.25, close: 98.51 } }), E2E_PARAMS);
  assert.equal(above.setups.find((s) => s.sweepIndex === 50 && s.side === "long")?.displacementIndex, 51);
});

test("engine: the entry open gaps through the stop → the trade is skipped and logged", () => {
  const res = runSweepEngine(e2eBars({ 55: { open: 97, high: 98, low: 96.5, close: 97.5 } }), E2E_PARAMS);
  assert.equal(res.skippedTrades.length, 1);
  const t = res.skippedTrades[0];
  assert.equal(t.gapSkipped, true);
  assert.ok(t.risk <= 0);
  assert.equal(t.rMultiple, null);
  assert.equal(res.funnel.long.momentumSignals, 1);
  assert.equal(res.funnel.long.entries, 0);
});

test("engine: a signal on the last bar is SIGNAL with no fill", () => {
  const res = runSweepEngine(e2eBars().slice(0, 55), E2E_PARAMS);
  assert.equal(res.current.long.state, "SIGNAL");
  assert.equal(res.trades.length + res.openTrades.length, 0);
});

test("engine: displacement-only mode enters at the open after step 2", () => {
  const res = runSweepEngine(e2eBars(), { ...E2E_PARAMS, displacementOnly: true });
  const t = [...res.trades, ...res.openTrades][0];
  assert.equal(t.signalIndex, 51);
  assert.equal(t.entryIndex, 52);
  assert.equal(t.entry, 100.25);
});

test("engine: in-progress states at the end of data", () => {
  const bars = e2eBars();
  const at = (k: number) => runSweepEngine(bars.slice(0, k + 1), E2E_PARAMS).current.long.state;
  assert.equal(at(50), "SWEPT");
  assert.equal(at(51), "HOLDING");
  assert.equal(at(52), "HOLDING");
  assert.equal(at(53), "MOMENTUM_WATCH");
  assert.equal(at(54), "SIGNAL");
  assert.equal(at(56), "IN_TRADE");
});

// ---------------------------------------------------------------------------------------------
// Pool detection on a hand-made series (lows; highs = low + 2).
// Week 1 = idx 0–4, week 2 = idx 5–9, week 3 = idx 10–14, week 4 = idx 15+.
// ---------------------------------------------------------------------------------------------

test("pools: swing lows found, swept pools removed, prior-week low dropped once taken", () => {
  const lows = [10, 10, 10, 8, 10, 10, 10, 9, 10, 10, 10, 10, 8.5, 10, 10, 10, 10, 10, 10];
  const ds = dates(lows.length);
  assert.equal(weekKey(ds[5]), weekKey(ds[9]));
  assert.notEqual(weekKey(ds[9]), weekKey(ds[10]));
  const bars: SweepBar[] = lows.map((l, i) => ({ date: ds[i], open: l + 1, high: l + 2, low: l, close: l + 1, volume: 1000 }));
  const finder = makePoolFinder(bars, new Array(bars.length).fill(0), P);
  const fmt = (t: number) =>
    finder
      .at("long", t)
      .map((p) => `${p.type}:${p.v}@${p.formedIndex}`)
      .sort();

  // Bar 11 (week 3): swings at idx 3 (8) and idx 7 (9). Week 2's low (9 @ idx 7) is the same level → one pool.
  assert.deepEqual(fmt(11), ["prior_week:9@7", "swing:8@3"]);
  // Bar 6 (week 2): week 1's low 8 is a pool; the idx 3 swing is not confirmed yet (needs idx 4–6).
  assert.deepEqual(fmt(6), ["prior_week:8@3"]);
  // Swing-only view: with prior-week pools off, idx 3 counts from bar 7 (3 bars after it) on.
  const swingsOnly = makePoolFinder(bars, new Array(bars.length).fill(0), { ...P, usePriorWeek: false });
  assert.deepEqual(swingsOnly.at("long", 6), []);
  assert.deepEqual(
    swingsOnly.at("long", 7).map((p) => p.formedIndex),
    [3],
  );
  // Bar 14: idx 12 traded 8.5 < 9 → the 9 swing is swept, and week 2's low was taken earlier this week.
  assert.deepEqual(fmt(14), ["swing:8@3"]);
  // Bar 15 (week 4): week 3's low 8.5 is the new prior-week pool.
  assert.deepEqual(fmt(15), ["prior_week:8.5@12", "swing:8@3"]);
  // Short side mirrors: pools above price come from highs (view value = −high).
  const shortPools = finder.at("short", 11);
  assert.ok(shortPools.every((p) => p.v < 0));
});

// ---------------------------------------------------------------------------------------------
// Synthetic random walk (seeded) for the mirror and no-look-ahead tests.
// ---------------------------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cents = (x: number) => Math.round(x * 100) / 100;

function randomWalk(n: number, seed: number): SweepBar[] {
  const rnd = mulberry32(seed);
  const ds = dates(n, "2010-01-04");
  const bars: SweepBar[] = [];
  let close = 200;
  for (let i = 0; i < n; i++) {
    const open = cents(close * (1 + (rnd() - 0.5) * 0.01));
    const big = rnd() < 0.08;
    const move = (rnd() - 0.5) * (big ? 0.08 : 0.03);
    const c = cents(Math.max(5, open * (1 + move)));
    const high = cents(Math.max(open, c) * (1 + rnd() * 0.01));
    const low = cents(Math.min(open, c) * (1 - rnd() * 0.01));
    const volume = Math.round(1_000_000 * (0.6 + rnd() * 0.8) * (big ? 2.2 : 1));
    bars.push({ date: ds[i], open, high, low, close: c, volume });
    close = c;
  }
  return bars;
}

// Looser thresholds so the walk gives enough signals (about two dozen per side).
const LOOSE: SweepParams = { ...P, dispRangeAtr: 1.0, dispRvol: 1.2, closeZone: 0.4, momWindow: 8 };
const WALK = randomWalk(3000, 20261207);
const signalsOf = (bars: SweepBar[], params: SweepParams, side: "long" | "short") =>
  runSweepEngine(bars, params)
    .setups.filter((s) => s.side === side && s.outcome === "signal")
    .map((s) => s.signalDate);

test("synthetic walk produces enough signals on both sides for the tests to mean something", () => {
  const res = runSweepEngine(WALK, LOOSE);
  assert.ok(res.funnel.long.momentumSignals >= 15, `long signals ${res.funnel.long.momentumSignals}`);
  assert.ok(res.funnel.short.momentumSignals >= 15, `short signals ${res.funnel.short.momentumSignals}`);
});

test("mirror: p → C − p (highs/lows swapped, volume unchanged) turns every long signal into a short signal", () => {
  const C = 1000;
  const flipped: SweepBar[] = WALK.map((b) => ({
    date: b.date,
    open: C - b.open,
    high: C - b.low,
    low: C - b.high,
    close: C - b.close,
    volume: b.volume,
  }));
  const longOrig = signalsOf(WALK, LOOSE, "long");
  const shortOrig = signalsOf(WALK, LOOSE, "short");
  assert.ok(longOrig.length > 0 && shortOrig.length > 0);
  assert.deepEqual(signalsOf(flipped, LOOSE, "short"), longOrig);
  assert.deepEqual(signalsOf(flipped, LOOSE, "long"), shortOrig);

  const a = runSweepEngine(WALK, LOOSE);
  const b = runSweepEngine(flipped, LOOSE);
  const sig = (t: { side: string; entryDate: string; exitDate: string | null; exitReason: string | null; rMultiple: number | null }) =>
    `${t.entryDate}|${t.exitDate}|${t.exitReason}|${t.rMultiple?.toFixed(6)}`;
  assert.deepEqual(
    b.trades.filter((t) => t.side === "short").map(sig),
    a.trades.filter((t) => t.side === "long").map(sig),
  );
});

test("no look-ahead: cutting the data at 50 random dates leaves every earlier signal unchanged", () => {
  const rnd = mulberry32(42);
  const full = runSweepEngine(WALK, LOOSE);
  const key = (s: { side: string; signalIndex: number | null; sweepIndex: number }) => `${s.side}:${s.sweepIndex}:${s.signalIndex}`;
  const fullSignals = full.setups.filter((s) => s.outcome === "signal");
  const fullClosed = full.trades;
  let compared = 0;
  for (let i = 0; i < 50; i++) {
    const cut = LOOSE.scanStart + 5 + Math.floor(rnd() * (WALK.length - LOOSE.scanStart - 6));
    const part = runSweepEngine(WALK.slice(0, cut + 1), LOOSE);
    const want = fullSignals.filter((s) => (s.signalIndex as number) <= cut).map(key);
    const got = part.setups.filter((s) => s.outcome === "signal").map(key);
    assert.deepEqual(got, want, `cut at ${cut}`);
    const wantT = fullClosed.filter((t) => (t.exitIndex as number) <= cut).map((t) => `${t.id}:${t.exitIndex}:${t.rMultiple}`);
    const gotT = part.trades.map((t) => `${t.id}:${t.exitIndex}:${t.rMultiple}`);
    assert.deepEqual(gotT, wantT, `trades, cut at ${cut}`);
    compared += want.length;
  }
  assert.ok(compared > 50, `only ${compared} signals compared`);
});

test("no look-ahead guard: a replayed setup that would signal before an already-examined bar is dropped", () => {
  // After a failed setup the scan resumes at s+1. A replayed setup can then "signal" on a bar the
  // engine already passed, which only the later failure revealed. Literal replay keeps that signal
  // (and so changes history when the data is cut); the default drops it as "stale".
  const params: SweepParams = { ...P, dispRangeAtr: 0.9, dispRvol: 1.1, closeZone: 0.45, momWindow: 8, holdBars: 1 };
  const safe = runSweepEngine(WALK, params);
  const stale = safe.setups.filter((s) => s.failReason === "stale");
  assert.ok(stale.length >= 1, "the walk should contain at least one retroactive case");
  const literal = runSweepEngine(WALK, { ...params, allowRetroactiveSignals: true });
  const retro = literal.setups.find((s) => s.id === stale[0].id);
  assert.equal(retro?.outcome, "signal");
  const m = retro?.signalIndex as number;
  const cut = runSweepEngine(WALK.slice(0, m + 1), { ...params, allowRetroactiveSignals: true });
  assert.notEqual(cut.setups.find((s) => s.id === retro?.id)?.signalIndex, m, "literal replay changes when the data is cut");
});

// ---------------------------------------------------------------------------------------------
// Fill rules (long view arrays: entry 100, stop 95, R 5, partial 105, target 110).
// ---------------------------------------------------------------------------------------------

type Ohlc = [number, number, number, number];
function fills(rows: Ohlc[]) {
  const v = { op: rows.map((r) => r[0]), hi: rows.map((r) => r[1]), lo: rows.map((r) => r[2]), cl: rows.map((r) => r[3]) };
  return simulateFills(v, 0, 100, 95, 110, P);
}
const FLAT: Ohlc = [100, 101, 99, 100.5];

test("fills: an open through the stop exits at the open (gap exit)", () => {
  const f = fills([FLAT, [94, 96, 93, 95]]);
  assert.equal(f.exitReason, "stop");
  assert.deepEqual(
    f.legs.map((l) => [l.price, l.reason, l.atOpen, l.fraction]),
    [[94, "stop", true, 1]],
  );
  assert.equal(f.rMultiple, -1.2);
});

test("fills: stop and target on the same bar → the stop fills first", () => {
  const f = fills([FLAT, [100, 111, 94, 105]]);
  assert.equal(f.exitReason, "stop");
  assert.equal(f.legs.length, 1);
  assert.equal(f.legs[0].price, 95);
  assert.equal(f.rMultiple, -1);
});

test("fills: partial then target on the same bar", () => {
  const f = fills([FLAT, [100, 111, 99.5, 109]]);
  assert.equal(f.exitReason, "target");
  assert.deepEqual(
    f.legs.map((l) => [l.price, l.reason, l.fraction]),
    [
      [105, "partial", 0.5],
      [110, "target", 0.5],
    ],
  );
  assert.equal(f.rMultiple, 1.5);
});

test("fills: after the partial the stop moves to entry → breakeven exit", () => {
  const f = fills([FLAT, [101, 105.5, 101, 104], [102, 103, 99.5, 100]]);
  assert.equal(f.exitReason, "breakeven");
  assert.equal(f.rMultiple, 0.5);
});

test("fills: time stop sells at the close of entry + 15 (entry day = day 0)", () => {
  const rows: Ohlc[] = Array.from({ length: 20 }, () => FLAT);
  const f = fills(rows);
  assert.equal(f.exitReason, "time");
  assert.equal(f.exitIndex, 15);
  assert.equal(f.legs[0].price, 100.5);
  assert.equal(r2(f.rMultiple), 0.1);
});

test("fills: still open at the last bar → open, marked to the last close", () => {
  const f = fills([FLAT, FLAT, FLAT]);
  assert.equal(f.closed, false);
  assert.equal(f.exitIndex, null);
  assert.equal(r2(f.rMultiple), 0.1);
});

// ---------------------------------------------------------------------------------------------
// MSFT acceptance (spec "Acceptance tests on MSFT"), on the data agent's fixture.
// ---------------------------------------------------------------------------------------------

const FIXTURE = new URL("./fixtures/msft_daily.json", import.meta.url);
const HAVE_MSFT = existsSync(FIXTURE);
const MSFT: SweepBar[] = HAVE_MSFT ? JSON.parse(readFileSync(FIXTURE, "utf8")) : [];
const skipMsft = HAVE_MSFT ? false : "tests/fixtures/msft_daily.json is missing (the data agent writes it)";

const SPEC_TRADES = [
  ["long", "2018-02-09", "2018-02-13", "2018-02-14", 88.51, 83.57, 96.07, "2018-03-08", "time", 1.1],
  ["short", "2020-09-02", "2020-09-08", "2020-09-09", 207.6, 233.49, 176.6, "2020-09-30", "time", -0.11],
  ["long", "2022-01-24", "2022-01-31", "2022-02-01", 310.41, 274.99, 349.67, "2022-02-23", "time", -0.85],
  ["long", "2022-07-26", "2022-07-29", "2022-08-01", 277.82, 248.75, 315.95, "2022-08-22", "time", 0],
  ["long", "2026-06-25", "2026-07-01", "2026-07-02", 384.48, 347.88, 466.32, "2026-07-24", "time", -0.08],
  ["short", "2026-11-04", "2026-11-11", "2026-11-12", 521.1, 560.73, 477.15, "2026-12-01", "target", 1.05],
] as const;

const tradeRow = (t: {
  side: string;
  sweepDate: string;
  signalDate: string;
  entryDate: string;
  entry: number;
  stop: number;
  target: number;
  exitDate: string | null;
  exitReason: string | null;
  rMultiple: number | null;
}) => [t.side, t.sweepDate, t.signalDate, t.entryDate, r2(t.entry), r2(t.stop), r2(t.target), t.exitDate, t.exitReason, r2(t.rMultiple)];

test("MSFT parity: the spec's six trades, to the cent and to 0.01 R", { skip: skipMsft }, () => {
  // The fixture is Alpaca SIP volume. On 2020-03-03 its short displacement volume is 1.508× average,
  // a hair over the 1.5× rule, so this feed adds one short the reference data did not have.
  // With dispRvol 1.509 (a 0.06% nudge) the engine gives exactly the spec's six trades.
  const exact = runSweepEngine(MSFT, { ...P, dispRvol: 1.509 });
  assert.deepEqual(exact.trades.map(tradeRow), SPEC_TRADES.map((r) => [...r]));
  assert.equal(exact.openTrades.length + exact.skippedTrades.length, 0);

  const res = runSweepEngine(MSFT, P);
  const known = new Set(SPEC_TRADES.map((r) => `${r[0]}-${r[1]}`));
  assert.deepEqual(
    res.trades.filter((t) => known.has(t.id)).map(tradeRow),
    SPEC_TRADES.map((r) => [...r]),
  );
  const extra = res.trades.filter((t) => !known.has(t.id));
  assert.deepEqual(
    extra.map((t) => t.id),
    ["short-2020-03-03"],
  );
  assert.ok((extra[0].dispRvol as number) >= 1.5 && (extra[0].dispRvol as number) < 1.509);
  assert.equal(res.funnel.long.sweepDays, 228); // spec: "MSFT had 228 low-sweep days"
});

test("MSFT June 2026 long, step by step", { skip: skipMsft }, () => {
  const s = runSweepEngine(MSFT, P).setups.find((x) => x.id === "long-2026-06-25");
  assert.ok(s);
  assert.equal(s.pool.price, 356.28);
  assert.equal(s.pool.formedDate, "2026-03-30");
  assert.equal(s.sweepExtreme, 349.2);
  assert.equal(s.displacementDate, "2026-06-26");
  assert.equal(r2(s.dispRangeAtr), 1.71);
  assert.equal(Math.round(s.closeLocationPct as number), 83);
  assert.ok(Math.abs((s.dispRvol as number) - 4.32) < 0.02, `rvol ${s.dispRvol}`); // 4.31 on SIP volume
  assert.deepEqual(s.holdDates, ["2026-06-29", "2026-06-30"]);
  assert.equal(s.signalDate, "2026-07-01");
});

test("MSFT November 2026: the long sweep fails at step 2, the short wins", { skip: skipMsft }, () => {
  const res = runSweepEngine(MSFT, P);
  const nov25 = res.setups.find((x) => x.id === "long-2026-11-25");
  assert.ok(nov25);
  assert.equal(nov25.pool.price, 481.03);
  assert.equal(nov25.pool.type, "prior_week");
  assert.equal(nov25.failedStep, 2);
  const ctx = prepareSweep(MSFT, P);
  const i = MSFT.findIndex((b) => b.date === "2026-11-25");
  assert.equal(r2((MSFT[i].high - MSFT[i].low) / ctx.ind.atrPrev[i]), 0.96);
  assert.equal(r2(MSFT[i].volume / ctx.ind.avgVol[i]), 0.87);
  assert.equal(
    res.trades.filter((t) => t.side === "long" && t.entryDate.startsWith("2026-11")).length,
    0,
  );
  const nov4 = res.setups.find((x) => x.id === "short-2026-11-04");
  assert.equal(nov4?.pool.price, 551.15);
  assert.equal(nov4?.pool.formedDate, "2026-10-13");
  assert.equal(nov4?.displacementDate, "2026-11-05");
});

test("MSFT state after the Dec 4 close", { skip: skipMsft }, () => {
  const snap = buildSymbolSnapshot("MSFT", MSFT, P, { nextSessionDate: "2026-12-07" });
  assert.equal(snap.asOf, "2026-12-04");
  assert.equal(snap.lastClose, 450);
  assert.equal(r2(snap.atr), 15.66);
  assert.equal(snap.long.state, "IDLE");
  assert.equal(snap.short.state, "IDLE");
  assert.equal(snap.long.nearestPool?.price, 446.13);
  assert.equal(snap.long.nearestPool?.type, "prior_week");
  assert.equal(snap.short.nearestPool?.price, 495.9);
  assert.equal(snap.short.nearestPool?.type, "prior_week");
  assert.equal(r2(snap.long.floor), 422.64);
  assert.equal(r2(snap.short.floor), 519.39);
  const step2 = snap.long.checklist.find((c) => c.step === 2);
  assert.equal(step2?.numbers.minRange?.toFixed(1), "23.5");
  // Spec: 41.1M (27.4M average). The SIP feed's 20-day average is 27.53M → 41.3M. Allow 1%.
  assert.ok(Math.abs((step2?.numbers.minVolume as number) / 41.1e6 - 1) < 0.01);
  assert.equal(snap.headline, "MSFT is at step 0 on both sides. No sweep yet. Watch 446.13 below and 495.90 above.");
  assert.equal(snap.chartBars.length, 121);
  assert.equal(snap.chartBars[0].date, "2026-06-15");
  const letters = (d: string, side: string) =>
    snap.markers.filter((m) => m.date === d && m.side === side && m.failed === undefined).map((m) => m.letter);
  assert.ok(letters("2026-11-04", "short").includes("S"));
  assert.ok(letters("2026-11-05", "short").includes("D"));
  assert.ok(letters("2026-11-12", "short").includes("E"));
  assert.ok(letters("2026-12-01", "short").includes("T"));
});
