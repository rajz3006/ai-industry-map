import assert from "node:assert/strict";
import { test } from "node:test";
import { splitEarningsRows, usEasternDate } from "../src/lib/earningsSplit.ts";

const row = (date: string, epsActual: number | null = null) => ({ date, epsActual });
const rows = [row("2026-08-20", 1.1), row("2026-11-16"), row("2027-02-19")];

test("earnings dated today count as upcoming (the calendar used to skip them)", () => {
  const { next, previous } = splitEarningsRows(rows, "2026-11-16");
  assert.equal(next?.date, "2026-11-16");
  assert.equal(previous?.date, "2026-08-20");
});

test("a company that already reported today is both today's event and the latest previous", () => {
  const reported = [row("2026-08-20", 1.1), row("2026-11-16", 1.4), row("2027-02-19")];
  const { next, previous } = splitEarningsRows(reported, "2026-11-16");
  assert.equal(next?.date, "2026-11-16");
  assert.equal(previous?.date, "2026-11-16");
});

test("dates before today are past, dates after are upcoming", () => {
  // The day after: Nov 16 has slipped into the past, so it is "previous" and the next one is Feb.
  const { next, previous } = splitEarningsRows(rows, "2026-11-17");
  assert.equal(next?.date, "2027-02-19");
  assert.equal(previous?.date, "2026-11-16");
});

test("no rows, and all-past rows, give nulls without throwing", () => {
  assert.deepEqual(splitEarningsRows([], "2026-11-16"), { previous: null, next: null });
  assert.equal(splitEarningsRows([row("2026-01-01", 1)], "2026-11-16").next, null);
  assert.equal(splitEarningsRows([row("2027-01-01")], "2026-11-16").previous, null);
});

test("usEasternDate uses the US calendar, not UTC", () => {
  // 02:30 UTC on Nov 17 is still the evening of Nov 16 in New York.
  assert.equal(usEasternDate(new Date("2026-11-17T02:30:00Z")), "2026-11-16");
  assert.equal(usEasternDate(new Date("2026-11-17T12:00:00Z")), "2026-11-17");
  // DST: 03:30 UTC on Aug 5 is 23:30 EDT on Aug 4.
  assert.equal(usEasternDate(new Date("2026-08-05T03:30:00Z")), "2026-08-04");
});
