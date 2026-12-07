import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  addDays,
  easternToUtc,
  isEarlyClose,
  isSessionCompleted,
  isTradingDay,
  lastCompletedSession,
  nextSessionCompletion,
  nyseHolidays,
  tradingDaysBetween,
} from "../src/lib/sweep/calendar.ts";
import {
  alpacaEndParam,
  checkBars,
  LOAD_FAILED_REASON,
  loadSweepBars,
  mapAlpacaBars,
  packBars,
  unpackBars,
  type DailyBarProvider,
  type SweepBar,
} from "../src/lib/sweep/data.ts";
import type { AlpacaBar } from "../src/lib/alpaca.ts";
import { createSharedCache } from "../src/lib/sharedCache.ts";
import { DEGRADED_TTL_MS, degradedTtl } from "../src/lib/sweep/service.ts";

// --- Calendar ----------------------------------------------------------------------------------

test("calendar: NYSE full holidays, including observed and special dates", () => {
  const closed = [
    "2016-01-01", "2017-01-02", // New Year's Sunday → Monday
    "2018-01-15", "2018-02-19", "2018-03-30", "2018-05-28", "2018-07-04", "2018-09-03", "2018-11-22", "2018-12-25",
    "2018-12-05", // Bush day of mourning
    "2020-07-03", // Jul 4 on Saturday → Friday
    "2021-07-05", // Jul 4 on Sunday → Monday
    "2021-12-24", // Christmas on Saturday → Friday
    "2022-06-20", // first Juneteenth, Sunday → Monday
    "2023-01-02", "2024-03-29", "2024-06-19",
    "2025-01-09", // Carter day of mourning
    "2025-04-18", "2026-04-03", "2026-07-03", "2026-11-26", "2026-12-25",
    "2027-03-26", "2027-06-18", "2027-12-24",
  ];
  for (const d of closed) assert.equal(isTradingDay(d), false, d);
  // A Saturday New Year's Day is not observed on the Friday before.
  assert.equal(isTradingDay("2021-12-31"), true);
  assert.equal(isTradingDay("2027-12-31"), true);
  // No Juneteenth before 2022.
  assert.equal(isTradingDay("2021-06-18"), true);
  // Ten holidays in a normal year (2026), nine in 2016 (no Juneteenth; New Year's on a Friday).
  assert.equal(nyseHolidays(2026).size, 10);
  assert.equal(nyseHolidays(2016).size, 9);
});

test("calendar: weekends are closed and weekdays open", () => {
  assert.equal(isTradingDay("2026-12-05"), false); // Saturday
  assert.equal(isTradingDay("2026-12-06"), false); // Sunday
  assert.equal(isTradingDay("2026-12-04"), true);
  assert.equal(isTradingDay("2026-12-07"), true);
  // 2025: 261 weekdays − 10 holidays − the Carter closure; 2024: 262 weekdays − 10 holidays.
  assert.equal(tradingDaysBetween("2025-01-01", "2025-12-31").length, 250);
  assert.equal(tradingDaysBetween("2024-01-01", "2024-12-31").length, 252);
});

test("calendar: 1 PM early closes", () => {
  for (const d of ["2018-07-03", "2019-07-03", "2024-07-03", "2025-07-03", "2018-11-23", "2026-11-27", "2024-12-24", "2026-12-24"]) {
    assert.equal(isEarlyClose(d), true, d);
  }
  for (const d of ["2026-07-02", "2016-07-01", "2026-12-23", "2021-07-02", "2026-12-04"]) assert.equal(isEarlyClose(d), false, d);
  // A holiday is not an early close.
  assert.equal(isEarlyClose("2020-07-03"), false);
});

test("calendar: lastCompletedSession before and after 4:30 PM ET", () => {
  // Dec 7 2026 is a Monday (EST, UTC-5). 4:29 PM ET → Friday Dec 4; 4:30 PM ET → Dec 7.
  assert.equal(lastCompletedSession(new Date("2026-12-07T21:29:00Z")), "2026-12-04");
  assert.equal(lastCompletedSession(new Date("2026-12-07T21:30:00Z")), "2026-12-07");
  assert.equal(lastCompletedSession(new Date("2026-12-07T14:00:00Z")), "2026-12-04");
  // Weekend → Friday.
  assert.equal(lastCompletedSession(new Date("2026-12-06T18:00:00Z")), "2026-12-04");
  // Summer (EDT, UTC-4): 4:30 PM ET = 20:30Z.
  assert.equal(lastCompletedSession(new Date("2026-06-15T20:29:00Z")), "2026-06-12");
  assert.equal(lastCompletedSession(new Date("2026-06-15T20:30:00Z")), "2026-06-15");
  // Early close (Nov 27 2026): final at 1:30 PM ET.
  assert.equal(lastCompletedSession(new Date("2026-11-27T18:29:00Z")), "2026-11-25");
  assert.equal(lastCompletedSession(new Date("2026-11-27T18:30:00Z")), "2026-11-27");
  // Holiday (Thanksgiving) evening → the day before.
  assert.equal(lastCompletedSession(new Date("2026-11-26T23:00:00Z")), "2026-11-25");
  // Custom buffer.
  assert.equal(lastCompletedSession(new Date("2026-12-07T21:05:00Z"), 0), "2026-12-07");
  assert.equal(isSessionCompleted("2026-12-08", new Date("2026-12-07T23:00:00Z")), false);
});

test("calendar: Eastern conversions and next completion", () => {
  assert.equal(easternToUtc("2026-12-07", 16 * 60 + 30).toISOString(), "2026-12-07T21:30:00.000Z");
  assert.equal(easternToUtc("2026-07-01", 16 * 60).toISOString(), "2026-07-01T20:00:00.000Z");
  assert.equal(nextSessionCompletion(new Date("2026-12-04T22:00:00Z")).toISOString(), "2026-12-07T21:30:00.000Z");
  assert.equal(nextSessionCompletion(new Date("2026-11-25T22:00:00Z")).toISOString(), "2026-11-27T18:30:00.000Z");
  assert.equal(addDays("2024-02-28", 2), "2024-03-01");
});

// --- Alpaca bar mapping --------------------------------------------------------------------------

const ab = (t: string, o: number, h: number, l: number, c: number, v: number): AlpacaBar => ({ t, o, h, l, c, v });

test("mapAlpacaBars: timestamp → ET session date, sorted, deduped, partial bar dropped, rounded", () => {
  const raw = [
    ab("2026-12-07T05:00:00Z", 457.3, 460.17, 450.52, 452.25, 11_696_957), // live partial bar
    ab("2026-12-04T05:00:00Z", 457.95, 459.16, 446.13, 450, 28_309_758),
    ab("2026-07-01T04:00:00Z", 380.123456, 385, 379.5, 384.28, 30_000_000.4), // EDT midnight
    ab("2026-12-03T05:00:00Z", 470.31, 470.31, 465.51, 467.11, 20_487_723),
    ab("2026-12-03T05:00:00Z", 470.31, 470.31, 465.51, 467.12, 20_487_723), // duplicate: last wins
  ];
  const bars = mapAlpacaBars(raw, "2026-12-04");
  assert.deepEqual(bars.map((b) => b.date), ["2026-07-01", "2026-12-03", "2026-12-04"]);
  assert.equal(bars[0].open, 380.1235);
  assert.equal(bars[0].volume, 30_000_000);
  assert.equal(bars[1].close, 467.12);
  assert.deepEqual(bars[2], { date: "2026-12-04", open: 457.95, high: 459.16, low: 446.13, close: 450, volume: 28_309_758 });
});

test("alpacaEndParam: past date as is; today becomes now − 16 min", () => {
  const now = new Date("2026-12-07T22:00:00Z");
  assert.equal(alpacaEndParam("2026-12-04", now), "2026-12-04");
  assert.equal(alpacaEndParam("2026-12-07", now), "2026-12-07T21:44:00.000Z");
});

test("packBars/unpackBars round trip", () => {
  const bars = fixture().slice(-300);
  assert.deepEqual(unpackBars(packBars(bars)), bars);
  assert.deepEqual(unpackBars(packBars([])), []);
});

// --- Data checks ---------------------------------------------------------------------------------

/** `n` clean sessions ending on `end`, flat around 100 with steady volume. */
function series(n: number, end = "2026-12-04"): SweepBar[] {
  const days = tradingDaysBetween("2020-01-01", end).slice(-n);
  return days.map((date, i) => {
    // A unique 4th decimal per bar: no two bars repeat (a repeat counts as a stale bar).
    const c = Math.round((100 + Math.sin(i / 5) * 3) * 100) / 100 + (i % 100) / 10_000;
    const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
    return { date, open: r4(c - 0.5), high: r4(c + 1), low: r4(c - 1.25), close: r4(c), volume: 1_000_000 + (i % 7) * 10_000 };
  });
}

const fixture = (): SweepBar[] => JSON.parse(readFileSync(new URL("./fixtures/msft_daily.json", import.meta.url), "utf8"));

test("checkBars: clean data and the MSFT fixture pass", () => {
  const ok = checkBars(series(400), { expectedEnd: "2026-12-04" });
  assert.equal(ok.ok, true);
  const msft = checkBars(fixture(), { expectedEnd: "2026-12-04" });
  assert.ok(msft.ok);
  assert.equal(msft.bars.length, 2514);
  assert.deepEqual(msft.notes, []);
});

test("checkBars: a short history (new listing) is fine", () => {
  const r = checkBars(series(30), { expectedEnd: "2026-12-04" });
  assert.ok(r.ok);
  assert.equal(r.bars.length, 30);
});

test("checkBars: each recent failure type → DATA_ERROR with a plain reason", () => {
  const cases: [string, (b: SweepBar[]) => SweepBar[], RegExp][] = [
    ["empty", () => [], /^No price data\.$/],
    ["missing session", (b) => b.filter((x) => x.date !== "2026-11-20"), /^Missing session 2026-11-20\.$/],
    ["high below close", (b) => b.map((x) => (x.date === "2026-11-20" ? { ...x, high: x.close - 0.01 } : x)), /^High is below open or close on 2026-11-20\.$/],
    ["low above open", (b) => b.map((x) => (x.date === "2026-11-20" ? { ...x, low: x.open + 0.01 } : x)), /^Low is above open or close on 2026-11-20\.$/],
    ["zero volume", (b) => b.map((x) => (x.date === "2026-11-20" ? { ...x, volume: 0 } : x)), /^Volume is zero on 2026-11-20\.$/],
    ["out of order", (b) => [...b.slice(0, -2), b[b.length - 1], b[b.length - 2]], /^Bars are out of order/],
    ["bad price", (b) => b.map((x) => (x.date === "2026-11-20" ? { ...x, open: Number.NaN } : x)), /^The price on 2026-11-20 is not valid\.$/],
  ];
  for (const [name, mutate, reason] of cases) {
    const r = checkBars(mutate(series(400)), { expectedEnd: "2026-12-04" });
    assert.equal(r.ok, false, name);
    if (!r.ok) assert.match(r.reason, reason, name);
  }
  const upToWed = series(400, "2026-11-25");
  const holiday = checkBars([...upToWed, { ...upToWed[upToWed.length - 1], date: "2026-11-26" }]);
  assert.deepEqual(holiday, { ok: false, reason: "Bar on a closed day: 2026-11-26 (Thanksgiving Day)." });
});

test("checkBars: stale data (no bar for the last completed session) fails", () => {
  const r = checkBars(series(400, "2026-12-03"), { expectedEnd: "2026-12-04" });
  assert.deepEqual(r, { ok: false, reason: "Missing session 2026-12-04." });
});

/** Scales every bar on and after `from` by `k` (an unadjusted split or a level jump). */
function jumpFrom(bars: SweepBar[], from: string, k: number): SweepBar[] {
  return bars.map((b) => (b.date >= from ? { ...b, open: b.open * k, high: b.high * k, low: b.low * k, close: b.close * k } : b));
}

test("checkBars: a >40% move that reverts is a data error; a split explains it", () => {
  const spike = series(400).map((b) => (b.date === "2026-11-20" ? { ...b, close: b.close * 1.6, high: b.close * 1.6 } : b));
  const bad = checkBars(spike, { expectedEnd: "2026-12-04" });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.reason, /^The price moved \+\d+% on 2026-11-20, and there was no split\.$/);

  const split = jumpFrom(series(400), "2026-11-20", 0.25); // 4-for-1, not adjusted
  const noSplit = checkBars(split, { expectedEnd: "2026-12-04" });
  assert.equal(noSplit.ok, false); // holds, but volume does not confirm it
  const explained = checkBars(split, { expectedEnd: "2026-12-04", splits: [{ date: "2026-11-20", ratio: 4 }] });
  assert.ok(explained.ok);
  assert.equal(explained.notes.length, 1);
  assert.match(explained.notes[0], /explained by a split/);
});

test("checkBars: a real news move (holds the next day) passes", () => {
  const news = jumpFrom(series(400), "2026-11-20", 1.5).map((b) => (b.date === "2026-11-20" ? { ...b, volume: b.volume * 10 } : b));
  const r = checkBars(news, { expectedEnd: "2026-12-04" });
  assert.ok(r.ok);
  assert.equal(r.bars.length, 400);
});

test("checkBars: a big move on the latest bar needs heavy volume", () => {
  const quiet = jumpFrom(series(400), "2026-12-04", 1.5);
  assert.equal(checkBars(quiet).ok, false);
  const loud = quiet.map((b) => (b.date === "2026-12-04" ? { ...b, volume: b.volume * 3 } : b));
  assert.equal(checkBars(loud).ok, true);
});

test("checkBars: an old problem cuts the history instead of failing", () => {
  const bars = series(1000).map((b, i) => (i === 100 ? { ...b, volume: 0 } : b));
  const r = checkBars(bars, { expectedEnd: "2026-12-04" });
  assert.ok(r.ok);
  assert.equal(r.bars.length, 899);
  assert.equal(r.bars[0].date, bars[101].date);
  assert.match(r.notes[0], new RegExp(`^The history starts on ${bars[101].date}\\. The tab does not use older bars\\. The last problem: Volume is zero on ${bars[100].date}\\.$`));
  // Inside the recent window (last 260 bars) the same problem fails.
  const recent = series(1000).map((b, i) => (i === 900 ? { ...b, volume: 0 } : b));
  assert.equal(checkBars(recent, { expectedEnd: "2026-12-04" }).ok, false);
  // A symbol reuse (price ×40 overnight) is never a confirmed move.
  const reuse = jumpFrom(series(1000), series(1000)[200].date, 40);
  const cut = checkBars(reuse, { expectedEnd: "2026-12-04" });
  assert.ok(cut.ok);
  assert.equal(cut.bars.length, 800);
});

test("checkBars: a mid-history filler stretch cuts the history at its end", () => {
  // Bars 400–449 are a halt: flat at the last close, tiny volume (no zero-volume bar).
  const base = series(1000);
  const filler = base.map((b, i) =>
    i >= 400 && i < 450 ? { ...b, open: base[399].close, high: base[399].close, low: base[399].close, close: base[399].close, volume: 100 } : b
  );
  const r = checkBars(filler, { expectedEnd: "2026-12-04" });
  assert.ok(r.ok);
  assert.equal(r.bars[0].date, base[450].date);
  assert.equal(r.bars.length, 550);
  assert.match(r.notes[0], new RegExp(`The last problem: (The high and the low are the same on|The bar on) ${base[449].date}`));
  // The kept history is continuous and has no flat bar.
  assert.ok(r.bars.every((b) => b.high > b.low));
  assert.deepEqual(r.bars.map((b) => b.date), tradingDaysBetween(base[450].date, "2026-12-04"));
});

test("checkBars: one flat bar or one stale repeated bar is a problem", () => {
  const base = series(1000);
  const flat = base.map((b, i) => (i === 300 ? { ...b, open: b.close, high: b.close, low: b.close } : b));
  const r1 = checkBars(flat);
  assert.ok(r1.ok);
  assert.equal(r1.bars[0].date, base[301].date);
  assert.match(r1.notes[0], new RegExp(`The high and the low are the same on ${base[300].date}\\.$`));

  const stale = base.map((b, i) => (i === 500 ? { ...base[499], date: b.date } : b));
  const r2 = checkBars(stale);
  assert.ok(r2.ok);
  assert.equal(r2.bars[0].date, base[501].date);
  assert.match(r2.notes[0], new RegExp(`The bar on ${base[500].date} has the same prices as the day before\\.$`));

  // Inside the last 260 bars: DATA_ERROR.
  const recent = base.map((b, i) => (i === 900 ? { ...b, open: b.close, high: b.close, low: b.close } : b));
  assert.deepEqual(checkBars(recent), { ok: false, reason: `The high and the low are the same on ${base[900].date}.` });
});

// --- Cached loading ------------------------------------------------------------------------------

test("loadSweepBars: batches misses, caches per session, marks DATA_ERROR", async () => {
  const calls: string[][] = [];
  const full = series(300);
  const provider: DailyBarProvider = {
    name: "fake",
    feed: "sip",
    getDailyBars: async () => [],
    getDailyBarsMany: async (symbols) => {
      calls.push(symbols);
      return Object.fromEntries(symbols.map((s) => [s, s === "BAD" ? full.slice(0, -1) : full]));
    },
    getTotalReturnCloses: async () => ({}),
    getSplits: async (symbols) => Object.fromEntries(symbols.map((s) => [s, []])),
  };
  const cache = createSharedCache();
  const getOrLoad: typeof cache.getOrLoad = (k, t, l, o = {}) => cache.getOrLoad(k, t, l, { ...o, kv: false });
  const now = () => new Date("2026-12-05T15:00:00Z"); // Saturday → session Dec 4
  const res = await loadSweepBars(["AAA", "BBB", "BAD"], { provider, getOrLoad, now });
  assert.equal(calls.length, 1);
  assert.deepEqual([...calls[0]].sort(), ["AAA", "BAD", "BBB"]);
  assert.equal(res.AAA.asOfSession, "2026-12-04");
  assert.equal(res.AAA.check.ok, true);
  assert.deepEqual(res.AAA.bars, full);
  assert.deepEqual(res.BAD.check, { ok: false, reason: "Missing session 2026-12-04." });
  assert.deepEqual(res.BAD.bars, []);
  await loadSweepBars(["AAA", "BBB"], { provider, getOrLoad, now });
  assert.equal(calls.length, 1, "second load is served from the cache");
});

test("loadSweepBars: a failed provider batch marks only its symbols, is not cached, and all-fail throws", async () => {
  const full = series(300);
  let failOn: string | null = "CCC"; // any batch that holds this symbol fails
  const calls: string[][] = [];
  const provider: DailyBarProvider = {
    name: "fake",
    feed: "sip",
    getDailyBars: async () => [],
    getDailyBarsMany: async (symbols) => {
      calls.push(symbols);
      if (failOn !== null && symbols.includes(failOn)) throw new Error("upstream 503");
      return Object.fromEntries(symbols.map((s) => [s, full]));
    },
    getTotalReturnCloses: async () => ({}),
    getSplits: async (symbols) => Object.fromEntries(symbols.map((s) => [s, []])),
  };
  const cache = createSharedCache();
  const getOrLoad: typeof cache.getOrLoad = (k, t, l, o = {}) => cache.getOrLoad(k, t, l, { ...o, kv: false });
  const now = () => new Date("2026-12-05T15:00:00Z");
  // batchSize 2: batches [AAA, BBB] and [CCC, DDD]; the second one fails.
  const res = await loadSweepBars(["AAA", "BBB", "CCC", "DDD"], { provider, getOrLoad, now, batchSize: 2 });
  assert.equal(res.AAA.check.ok, true);
  assert.equal(res.BBB.check.ok, true);
  for (const s of ["CCC", "DDD"]) {
    assert.deepEqual(res[s].check, { ok: false, reason: LOAD_FAILED_REASON });
    assert.equal(res[s].loadFailed, true);
    assert.deepEqual(res[s].bars, []);
  }
  assert.equal(res.AAA.loadFailed, undefined);

  // The outage ends: the failed symbols load on the next call (nothing was cached for them).
  failOn = null;
  const before = calls.length;
  const again = await loadSweepBars(["AAA", "BBB", "CCC", "DDD"], { provider, getOrLoad, now, batchSize: 2 });
  assert.deepEqual(calls.slice(before).flat().sort(), ["CCC", "DDD"]);
  assert.equal(again.CCC.check.ok, true);
  assert.equal(again.DDD.loadFailed, undefined);

  // Every symbol fails: the error is thrown (the route answers 500).
  failOn = "EEE";
  await assert.rejects(loadSweepBars(["EEE"], { provider, getOrLoad, now }), /upstream 503/);

  // A list or pooled result with a load failure is cached for 2 minutes only.
  assert.equal(degradedTtl({ loadFailures: ["CCC"] }), DEGRADED_TTL_MS);
  assert.equal(DEGRADED_TTL_MS, 120_000);
  assert.equal(degradedTtl({ loadFailures: [] }), undefined);
  assert.equal(degradedTtl({}), undefined);
});

test("loadSweepBars: an old bad bar cuts the history the engine gets (regression)", async () => {
  const full = series(600);
  // A flat filler bar outside the last 260 sessions: checkBars keeps the data but starts after it.
  const bad = full.map((b, i) => (i === 100 ? { ...b, open: b.close, high: b.close, low: b.close } : b));
  const provider: DailyBarProvider = {
    name: "fake",
    feed: "sip",
    getDailyBars: async () => [],
    getDailyBarsMany: async (symbols) => Object.fromEntries(symbols.map((s) => [s, bad])),
    getTotalReturnCloses: async () => ({}),
    getSplits: async (symbols) => Object.fromEntries(symbols.map((s) => [s, []])),
  };
  const cache = createSharedCache();
  const getOrLoad: typeof cache.getOrLoad = (k, t, l, o = {}) => cache.getOrLoad(k, t, l, { ...o, kv: false });
  const res = await loadSweepBars(["CUT"], { provider, getOrLoad, now: () => new Date("2026-12-05T15:00:00Z") });
  assert.equal(res.CUT.check.ok, true);
  assert.equal(res.CUT.bars[0].date, full[101].date, "bars start after the bad bar");
  assert.equal(res.CUT.bars.length, 499);
  assert.ok(res.CUT.check.ok && res.CUT.check.notes[0].startsWith(`The history starts on ${full[101].date}.`));
});
