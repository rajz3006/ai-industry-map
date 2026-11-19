import assert from "node:assert/strict";
import { test } from "node:test";
import { screenCompany, trailingTwelveMonths, SPECIAL_SYMBOLS, type CompanyFacts } from "../src/lib/balanceScreen/compute.ts";

type F = { start?: string; end: string; val: number; form: string; filed: string };
const NOW = new Date("2026-11-19T00:00:00Z").getTime();

const fy = (year: number, val: number, form = "10-K"): F => ({ start: `${year}-01-01`, end: `${year}-12-31`, val, form, filed: `${year + 1}-02-15` });
const ytd = (year: number, val: number): F => ({ start: `${year}-01-01`, end: `${year}-09-30`, val, form: "10-Q", filed: `${year}-11-01` });
const point = (end: string, val: number, form = "10-Q"): F => ({ end, val, form, filed: end });

function facts(tags: Record<string, F[]>): CompanyFacts {
  const g: Record<string, { units: { USD: F[] } }> = {};
  for (const [tag, list] of Object.entries(tags)) g[tag] = { units: { USD: list } };
  return { facts: { "us-gaap": g } } as unknown as CompanyFacts;
}

/** Five fiscal years 2021-2025 plus a 9-month 2026 filing. `margin` is the FCF margin to build in. */
function company(opts: { margin?: number; revenue?: number; debt?: number; interest?: number; opMargin?: number; capexShare?: number; netIncome?: number }) {
  const revenue = opts.revenue ?? 1000;
  const margin = opts.margin ?? 0.2;
  const capexShare = opts.capexShare ?? 0.05;
  const ocfPct = margin + capexShare;
  const years = [2021, 2022, 2023, 2024, 2025];
  const rev = [...years.map((y) => fy(y, revenue)), ytd(2025, revenue * 0.75), ytd(2026, revenue * 0.75)];
  const ocf = [...years.map((y) => fy(y, revenue * ocfPct)), ytd(2025, revenue * ocfPct * 0.75), ytd(2026, revenue * ocfPct * 0.75)];
  const cap = [...years.map((y) => fy(y, revenue * capexShare)), ytd(2025, revenue * capexShare * 0.75), ytd(2026, revenue * capexShare * 0.75)];
  const opinc = [fy(2025, revenue * (opts.opMargin ?? 0.25)), ytd(2025, revenue * 0.75 * (opts.opMargin ?? 0.25)), ytd(2026, revenue * 0.75 * (opts.opMargin ?? 0.25))];
  const interest = [fy(2025, opts.interest ?? 1), ytd(2025, (opts.interest ?? 1) * 0.75), ytd(2026, (opts.interest ?? 1) * 0.75)];
  const ni = [fy(2025, opts.netIncome ?? revenue * 0.1), ytd(2025, 50), ytd(2026, 50)];
  return facts({
    Revenues: rev,
    NetCashProvidedByUsedInOperatingActivities: ocf,
    PaymentsToAcquirePropertyPlantAndEquipment: cap,
    OperatingIncomeLoss: opinc,
    InterestExpense: interest,
    NetIncomeLoss: ni,
    LongTermDebt: [point("2025-12-31", opts.debt ?? 50, "10-K"), point("2026-06-30", opts.debt ?? 50), point("2026-09-30", opts.debt ?? 50)],
    CashAndCashEquivalentsAtCarryingValue: [point("2026-09-30", 300)],
  });
}

test("trailing twelve months = latest fiscal year + this year-to-date - last year's year-to-date", () => {
  const ocf = [fy(2025, 100), ytd(2025, 70), ytd(2026, 90)].map((f) => ({ ...f, start: f.start!, tag: "x" }));
  assert.deepEqual(trailingTwelveMonths(ocf), { v: 120, end: "2026-09-30" });
});

test("a latest period that is already a full year is used as is", () => {
  const arr = [fy(2025, 100)].map((f) => ({ ...f, start: f.start!, tag: "x" }));
  assert.deepEqual(trailingTwelveMonths(arr), { v: 100, end: "2025-12-31" });
});

test("no prior-year comparison means no trailing figure rather than a wrong one", () => {
  const arr = [fy(2025, 100), ytd(2026, 90)].map((f) => ({ ...f, start: f.start!, tag: "x" }));
  assert.equal(trailingTwelveMonths(arr), null);
});

test("steady 20% earner with little debt is a durable earner, grade A", () => {
  const out = screenCompany("AAA", company({ margin: 0.2 }), NOW);
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(out.result.tier, "Durable earner");
  assert.equal(out.result.grade, "A");
  assert.equal(out.result.yearsOfHistory, 5);
  assert.ok(Math.abs(out.result.fcfMargin - 0.2) < 1e-9);
  assert.equal(out.result.periodEnd, "2026-09-30");
  assert.equal(out.result.stale, false);
});

test("net debt above 1.5x operating cash flow makes an earner 'leveraged'", () => {
  // OCF = 250 on revenue 1000; debt 2000 - cash 300 = 1700 net debt = 6.8x.
  const out = screenCompany("BBB", company({ margin: 0.2, debt: 2000 }), NOW);
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(out.result.tier, "Earner · leveraged");
  assert.equal(out.result.tests.F4, false);
});

test("weak interest cover makes an earner 'leveraged' even with modest debt", () => {
  // operating income 250, interest 100 -> 2.5x cover.
  const out = screenCompany("CCC", company({ margin: 0.2, interest: 100 }), NOW);
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(out.result.tier, "Earner · leveraged");
  assert.equal(out.result.tests.F3, false);
});

test("negative free cash flow with positive operating cash flow and profits is debt-funded", () => {
  // margin -0.30: OCF 5%, capex 35%.
  const out = screenCompany("DDD", company({ margin: -0.3, capexShare: 0.35 }), NOW);
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(out.result.tier, "Borrower · debt-funded");
});

test("negative free cash flow with a net loss is pre-profit", () => {
  const out = screenCompany("EEE", company({ margin: -0.3, capexShare: 0.35, netIncome: -100 }), NOW);
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(out.result.tier, "Borrower · pre-profit");
});

test("a rounding-size negative free cash flow is break-even, not a borrower", () => {
  const out = screenCompany("FFF", company({ margin: -0.005, capexShare: 0.1 }), NOW);
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(out.result.tier, "Stretched");
});

test("a margin far above the company's own history is flagged as peak-cycle risk", () => {
  const f = company({ margin: 0.05 });
  // Rewrite the trailing year so margin jumps to ~40% (fiscal 2021-2025 stay at 5%).
  const g = f.facts!["us-gaap"];
  g.NetCashProvidedByUsedInOperatingActivities.units!.USD = [
    ...[2021, 2022, 2023, 2024, 2025].map((y) => fy(y, 100)),
    ytd(2025, 75),
    ytd(2026, 75 + 300),
  ];
  g.PaymentsToAcquirePropertyPlantAndEquipment.units!.USD = [
    ...[2021, 2022, 2023, 2024, 2025].map((y) => fy(y, 50)),
    ytd(2025, 37.5),
    ytd(2026, 37.5),
  ];
  const out = screenCompany("GGG", f, NOW);
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(out.result.peakCycle, true);
  assert.equal(out.result.tier, "Earner · peak-cycle risk");
});

test("8-K recasts of the same periods do not overwrite 10-K figures", () => {
  const f = company({ margin: 0.2 });
  const g = f.facts!["us-gaap"];
  // A later-filed 8-K with a wildly different 2025 revenue must be ignored.
  g.Revenues.units!.USD.push({ start: "2025-01-01", end: "2025-12-31", val: 1, form: "8-K", filed: "2026-08-01" });
  const out = screenCompany("HHH", f, NOW);
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(out.result.yearsOfHistory, 5);
  assert.equal(out.result.revenue, 1000);
});

test("a company with no US-GAAP facts is 'Not screened' with a reason", () => {
  const out = screenCompany("III", { facts: {} } as CompanyFacts, NOW);
  assert.equal(out.ok, false);
  if (out.ok) return;
  assert.equal(out.tier, "Not screened");
  assert.match(out.reason, /US-GAAP/);
  assert.equal(screenCompany("JJJ", null, NOW).ok, false);
});

test("a latest period older than ~200 days is marked stale", () => {
  const out = screenCompany("KKK", company({ margin: 0.2 }), new Date("2027-06-01T00:00:00Z").getTime());
  assert.ok(out.ok);
  if (!out.ok) return;
  assert.equal(out.result.stale, true);
});

test("banks, REITs and regulated utilities are not run through the FCF screen", () => {
  for (const s of ["GS", "EQIX", "NEE"]) assert.ok(SPECIAL_SYMBOLS.has(s));
  assert.equal(SPECIAL_SYMBOLS.has("MSFT"), false);
});
