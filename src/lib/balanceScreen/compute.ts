// Cash-flow / balance-sheet profile of one company, computed from SEC EDGAR "company facts"
// (XBRL). Pure functions only — no network, no `next/*` and no `@/` imports — so it runs under
// plain `node --test`. The service in service.ts feeds it facts and decides when to recompute.
//
// Rule set (same as scripts/earners-vs-borrowers.mjs, which wrote the first version):
//   FCF    = operating cash flow - capex, trailing twelve months (TTM) to the latest filed quarter.
//   Margin = FCF / revenue.
//   Net debt = total debt - cash and short-term investments (latest balance sheet).
//   Tests (each is skipped when its data is missing): F1 FCF positive in every one of the last
//   3-5 fiscal years; F2 worst fiscal-year FCF margin >= 5%; F3 interest cover >= 8x (or no
//   meaningful interest); F4 net debt <= 1.5x operating cash flow (or net cash); F5 next-12-month
//   debt maturities <= cash.
//   Every "tier" label below is this module's inference, not a statement by the company.

export type Tier =
  | "Durable earner"
  | "Earner · mixed record"
  | "Earner · peak-cycle risk"
  | "Earner · short history"
  | "Earner · leveraged"
  | "Stretched"
  | "Borrower · debt-funded"
  | "Borrower · pre-profit"
  | "Special"
  | "Not screened";

/** Display / sort order, best balance sheet first. */
export const TIER_ORDER: Tier[] = [
  "Durable earner",
  "Earner · mixed record",
  "Earner · peak-cycle risk",
  "Earner · short history",
  "Earner · leveraged",
  "Stretched",
  "Borrower · debt-funded",
  "Borrower · pre-profit",
  "Special",
  "Not screened",
];

/** Banks, asset managers, REITs and regulated utilities: operating cash flow does not measure
 * them the way it measures an operating company, so the FCF screen is not applied. */
export const SPECIAL_SYMBOLS: ReadonlySet<string> = new Set(
  "GS APO BX BLK KKR OWL BN EQIX DLR IRM NEE D ETR AEP".split(" ")
);

export interface ScreenResult {
  tier: Tier;
  grade: "A" | "B" | "C" | "?";
  /** End of the latest period the TTM figures run to (YYYY-MM-DD). */
  periodEnd: string;
  /** True when that period is more than ~200 days old (a late or infrequent filer). */
  stale: boolean;
  revenue: number;
  operatingCashFlow: number;
  capex: number | null;
  fcf: number;
  fcfMargin: number;
  netDebt: number | null;
  netDebtToOcf: number | null;
  interestCoverage: number | null;
  leaseLiabilities: number;
  /** Worst / median FCF margin across the last up-to-5 fiscal years. */
  minMargin: number | null;
  medianMargin: number | null;
  yearsOfHistory: number;
  tests: Partial<Record<"F1" | "F2" | "F3" | "F4" | "F5", boolean>>;
  peakCycle: boolean;
  /** Buybacks + dividends (TTM) exceed FCF. */
  payoutExceedsFcf: boolean;
  /** Debt change over about the last two quarters, when both balance sheets are available. */
  debtChange: number | null;
  /** FCF equals operating cash flow because no capex line was found. */
  capexMissing: boolean;
  /** No debt tag found and interest cost is ~zero, so debt is treated as none. */
  debtAssumedZero: boolean;
}

export type ScreenOutcome =
  | { ok: true; result: ScreenResult }
  | { ok: false; reason: string; tier: "Not screened" };

// --- facts model ------------------------------------------------------------------------------

interface Fact {
  start?: string;
  end: string;
  val: number;
  form: string;
  filed: string;
}
type Units = Record<string, Fact[]>;
export interface CompanyFacts {
  facts?: Record<string, Record<string, { units?: Units }>>;
}

interface Flow {
  start: string;
  end: string;
  val: number;
  form: string;
  filed: string;
  tag: string;
}
interface Instant {
  end: string;
  val: number;
  filed: string;
  tag: string;
}

const DAY = 864e5;
const ANNUAL_FORMS = new Set(["10-K", "10-K/A", "20-F", "20-F/A", "40-F", "40-F/A"]);
// 8-K recasts reuse the same periods with recast values and would overwrite 10-K facts.
const PERIODIC_FORMS = new Set([...ANNUAL_FORMS, "10-Q", "10-Q/A"]);
const days = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / DAY;

const TAGS = {
  rev: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet", "RevenuesNetOfInterestExpense"],
  ocf: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
  capex: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsForCapitalImprovements"],
  opinc: ["OperatingIncomeLoss"],
  ni: ["NetIncomeLoss", "ProfitLoss"],
  interest: ["InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt"],
  buyback: ["PaymentsForRepurchaseOfCommonStock"],
  dividends: ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock"],
  cash: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
  sti: ["MarketableSecuritiesCurrent", "ShortTermInvestments", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"],
  debtTotal: ["DebtLongtermAndShorttermCombinedAmount", "LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities", "LongTermDebt", "DebtAndCapitalLeaseObligations"],
  debtNoncurrent: ["LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations", "ConvertibleLongTermNotesPayable", "ConvertibleNotesPayableNoncurrent", "LongTermNotesPayable", "SeniorNotesNoncurrent"],
  debtCurrent: ["LongTermDebtCurrent", "DebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent"],
  shortBorrow: ["ShortTermBorrowings", "CommercialPaper"],
  maturity12: ["LongTermDebtMaturitiesRepaymentsOfPrincipalInNextTwelveMonths"],
  opLease: ["OperatingLeaseLiability"],
  finLease: ["FinanceLeaseLiability"],
} as const;

/** Duration facts merged across tags (an earlier tag wins a period), deduped by start|end. */
function flows(g: Record<string, { units?: Units }>, tags: readonly string[]): Flow[] {
  const seen = new Map<string, Flow>();
  for (const tag of tags) {
    for (const x of g[tag]?.units?.USD ?? []) {
      if (!x.start || !PERIODIC_FORMS.has(x.form)) continue;
      const k = `${x.start}|${x.end}`;
      const prev = seen.get(k);
      if (!prev || (prev.tag === tag && x.filed > prev.filed)) seen.set(k, { start: x.start, end: x.end, val: x.val, form: x.form, filed: x.filed, tag });
    }
  }
  return [...seen.values()];
}

/** Point-in-time facts merged across tags, deduped by end date, newest first. */
function instants(g: Record<string, { units?: Units }>, tags: readonly string[]): Instant[] {
  const seen = new Map<string, Instant>();
  for (const tag of tags) {
    for (const x of g[tag]?.units?.USD ?? []) {
      if (x.start || !PERIODIC_FORMS.has(x.form)) continue;
      const prev = seen.get(x.end);
      if (!prev || (prev.tag === tag && x.filed > prev.filed)) seen.set(x.end, { end: x.end, val: x.val, filed: x.filed, tag });
    }
  }
  return [...seen.values()].sort((a, b) => (a.end < b.end ? 1 : -1));
}

/**
 * Trailing twelve months. A filing reports year-to-date totals, so: latest fiscal year +
 * current year-to-date - the same year-to-date a year earlier. A latest period that is already
 * a full year is used as is.
 */
export function trailingTwelveMonths(arr: Flow[]): { v: number; end: string } | null {
  if (!arr.length) return null;
  const latestEnd = arr.reduce((m, x) => (x.end > m ? x.end : m), "");
  const ytd = arr.filter((x) => x.end === latestEnd).reduce((m, x) => (days(x.start, x.end) > days(m.start, m.end) ? x : m));
  const d = days(ytd.start, ytd.end);
  if (d >= 340 && d <= 380) return { v: ytd.val, end: latestEnd };
  const fy = arr
    .filter((x) => {
      const dd = days(x.start, x.end);
      return dd >= 340 && dd <= 380 && Math.abs(days(x.end, ytd.start)) <= 10;
    })
    .sort((a, b) => (a.end < b.end ? 1 : -1))[0];
  const prior = arr.find((x) => Math.abs(days(x.start, x.end) - d) <= 10 && Math.abs(days(x.end, ytd.end) - 365) <= 12);
  if (!fy || !prior) return null;
  return { v: fy.val + ytd.val - prior.val, end: latestEnd };
}

function annual(arr: Flow[], n: number): Flow[] {
  const m = new Map<string, Flow>();
  for (const x of arr) {
    const dd = days(x.start, x.end);
    if (dd < 340 || dd > 380 || !ANNUAL_FORMS.has(x.form)) continue;
    const prev = m.get(x.end);
    if (!prev || x.filed > prev.filed) m.set(x.end, x);
  }
  return [...m.values()].sort((a, b) => (a.end < b.end ? -1 : 1)).slice(-n);
}

function median(a: number[]): number | null {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

function debtAt(g: Record<string, { units?: Units }>, end: string): number | null {
  const at = (tags: readonly string[]) => instants(g, tags).find((x) => x.end === end)?.val;
  const total = at(TAGS.debtTotal);
  if (total !== undefined) return total;
  const noncurrent = at(TAGS.debtNoncurrent);
  if (noncurrent === undefined) return null;
  return noncurrent + (at(TAGS.debtCurrent) ?? 0) + (at(TAGS.shortBorrow) ?? 0);
}

// --- the screen -------------------------------------------------------------------------------

export function screenCompany(_symbol: string, facts: CompanyFacts | null | undefined, now: number = Date.now()): ScreenOutcome {
  const notScreened = (reason: string): ScreenOutcome => ({ ok: false, reason, tier: "Not screened" });
  const g = facts?.facts?.["us-gaap"];
  if (!g) return notScreened("No US-GAAP XBRL facts on EDGAR (foreign or IFRS filer)");

  const ocfArr = flows(g, TAGS.ocf);
  const revArr = flows(g, TAGS.rev);
  const ocf = trailingTwelveMonths(ocfArr);
  const rev = trailingTwelveMonths(revArr);
  if (!ocf || !rev || rev.v <= 0) return notScreened("No USD operating-cash-flow or revenue history to build a trailing twelve months");

  const capexArr = flows(g, TAGS.capex);
  const capexT = trailingTwelveMonths(capexArr);
  const capex = capexT ? capexT.v : null;
  const opinc = trailingTwelveMonths(flows(g, TAGS.opinc));
  const ni = trailingTwelveMonths(flows(g, TAGS.ni));
  const interestT = trailingTwelveMonths(flows(g, TAGS.interest));
  const buyback = trailingTwelveMonths(flows(g, TAGS.buyback));
  const dividends = trailingTwelveMonths(flows(g, TAGS.dividends));

  const fcf = ocf.v - (capex ?? 0);
  const margin = fcf / rev.v;

  // Fiscal-year record (last 5).
  const revA = annual(revArr, 6);
  const capA = annual(capexArr, 6);
  const record: { fcf: number; margin: number }[] = [];
  for (const o of annual(ocfArr, 6)) {
    const r = revA.find((x) => x.end === o.end);
    if (!r || r.val <= 0) continue;
    const f = o.val - (capA.find((x) => x.end === o.end)?.val ?? 0);
    record.push({ fcf: f, margin: f / r.val });
  }
  const rec5 = record.slice(-5);

  // Balance sheet.
  const dates = new Set<string>();
  for (const t of [...TAGS.debtTotal, ...TAGS.debtNoncurrent]) for (const x of g[t]?.units?.USD ?? []) if (!x.start) dates.add(x.end);
  const sortedDates = [...dates].sort().reverse();
  let debt: number | null = null;
  let debtEnd: string | null = null;
  for (const d of sortedDates.slice(0, 6)) {
    const v = debtAt(g, d);
    if (v !== null) {
      debt = v;
      debtEnd = d;
      break;
    }
  }
  let debtPrev: number | null = null;
  if (debtEnd) {
    const target = new Date(debtEnd).getTime() - 182 * DAY;
    const near = sortedDates.map((d) => ({ d, off: Math.abs(new Date(d).getTime() - target) })).sort((a, b) => a.off - b.off)[0];
    if (near && near.off <= 45 * DAY) debtPrev = debtAt(g, near.d);
  }
  const cash = (instants(g, TAGS.cash)[0]?.val ?? 0) + (instants(g, TAGS.sti)[0]?.val ?? 0);
  const interest = interestT?.v ?? null;
  let debtAssumedZero = false;
  if (debt === null && (interest === null || Math.abs(interest) < 0.01 * Math.max(ocf.v, 1))) {
    debt = 0;
    debtAssumedZero = true;
  }
  const maturity12 = instants(g, TAGS.maturity12)[0]?.val ?? null;
  const lease = (instants(g, TAGS.opLease)[0]?.val ?? 0) + (instants(g, TAGS.finLease)[0]?.val ?? 0);

  const netDebt = debt === null ? null : debt - cash;
  const netCash = netDebt !== null && netDebt <= 0;
  const ndOcf = netDebt === null || ocf.v <= 0 ? null : netDebt / ocf.v;

  // Original group (FCF sign and size), kept so the tier can be read against the simple rule.
  // |margin| < 1% is break-even: the sign of a rounding-size FCF means nothing.
  let base: "fortress" | "earner" | "stretched" | "debt-funded" | "pre-profit";
  if (fcf > 0 || margin > -0.01) {
    base = fcf > 0 && margin >= 0.15 && (netCash || (ndOcf !== null && ndOcf < 1)) ? "fortress" : margin >= 0.05 ? "earner" : "stretched";
  } else {
    base = ocf.v <= 0 || (ni !== null && ni.v < 0) ? "pre-profit" : "debt-funded";
  }

  // Added tests.
  const tests: ScreenResult["tests"] = {};
  let minMargin: number | null = null;
  let medianMargin: number | null = null;
  if (rec5.length >= 3) {
    tests.F1 = rec5.every((r) => r.fcf > 0);
    minMargin = Math.min(...rec5.map((r) => r.margin));
    medianMargin = median(rec5.map((r) => r.margin));
    tests.F2 = minMargin >= 0.05;
  }
  let coverage: number | null = null;
  if (interest !== null && interest > 0 && opinc) {
    coverage = opinc.v / interest;
    tests.F3 = coverage >= 8;
  } else if (debt === 0 || (interest !== null && interest <= 0.01 * ocf.v)) {
    tests.F3 = true;
  }
  if (netDebt !== null) tests.F4 = netCash || (ocf.v > 0 && netDebt / ocf.v <= 1.5);
  if (maturity12 !== null) tests.F5 = maturity12 <= cash;

  const vals = Object.values(tests);
  const nFail = vals.filter((v) => v === false).length;
  const grade: ScreenResult["grade"] = vals.length >= 4 ? (nFail === 0 ? "A" : nFail === 1 ? "B" : "C") : "?";
  const peakCycle = medianMargin !== null && margin > 0.1 && margin > 1.5 * medianMargin;
  const payout = (buyback?.v ?? 0) + (dividends?.v ?? 0);

  let tier: Tier;
  if (base === "stretched") tier = "Stretched";
  else if (base === "debt-funded") tier = "Borrower · debt-funded";
  else if (base === "pre-profit") tier = "Borrower · pre-profit";
  else if (tests.F3 === false || tests.F4 === false) tier = "Earner · leveraged";
  else if (rec5.length < 3) tier = "Earner · short history";
  else if (peakCycle) tier = "Earner · peak-cycle risk";
  else if (grade === "A" || grade === "B") tier = "Durable earner";
  else tier = "Earner · mixed record";

  return {
    ok: true,
    result: {
      tier,
      grade,
      periodEnd: ocf.end,
      stale: (now - new Date(ocf.end).getTime()) / DAY > 200,
      revenue: rev.v,
      operatingCashFlow: ocf.v,
      capex,
      fcf,
      fcfMargin: margin,
      netDebt,
      netDebtToOcf: ndOcf,
      interestCoverage: coverage,
      leaseLiabilities: lease,
      minMargin,
      medianMargin,
      yearsOfHistory: rec5.length,
      tests,
      peakCycle,
      payoutExceedsFcf: fcf > 0 ? payout > fcf : payout > 0,
      debtChange: debt !== null && debtPrev !== null ? debt - debtPrev : null,
      capexMissing: capex === null,
      debtAssumedZero,
    },
  };
}
