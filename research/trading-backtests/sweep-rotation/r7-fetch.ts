// R7 data step: SEC EDGAR company facts for every map symbol, trimmed to the tags that
// src/lib/balanceScreen/compute.ts reads (list copied from its TAGS). Writes data/r7-facts.json.
import { readFileSync, writeFileSync } from "node:fs";
const DIR = new URL("./", import.meta.url).pathname;
const TAGS = ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet", "RevenuesNetOfInterestExpense",
  "NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
  "PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsForCapitalImprovements", "OperatingIncomeLoss", "NetIncomeLoss", "ProfitLoss",
  "InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt", "PaymentsForRepurchaseOfCommonStock", "PaymentsOfDividends", "PaymentsOfDividendsCommonStock",
  "CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "MarketableSecuritiesCurrent", "ShortTermInvestments", "AvailableForSaleSecuritiesDebtSecuritiesCurrent",
  "DebtLongtermAndShorttermCombinedAmount", "LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities", "LongTermDebt", "DebtAndCapitalLeaseObligations",
  "LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations", "ConvertibleLongTermNotesPayable", "ConvertibleNotesPayableNoncurrent", "LongTermNotesPayable", "SeniorNotesNoncurrent",
  "LongTermDebtCurrent", "DebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent", "ShortTermBorrowings", "CommercialPaper",
  "LongTermDebtMaturitiesRepaymentsOfPrincipalInNextTwelveMonths", "OperatingLeaseLiability", "FinanceLeaseLiability"];
const UA = { "User-Agent": process.env.SEC_EDGAR_CONTACT ?? "research-script admin@example.com" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const tick: any = await (await fetch("https://www.sec.gov/files/company_tickers.json", { headers: UA })).json();
const cik = new Map<string, string>();
for (const v of Object.values(tick) as any[]) cik.set(String(v.ticker).toUpperCase(), String(v.cik_str).padStart(10, "0"));
const out: Record<string, any> = {};
for (const s of uni.symbols as string[]) {
  const c = cik.get(s.replace(".", "-")) ?? cik.get(s);
  if (!c) { out[s] = null; console.log(s, "no CIK"); continue; }
  await sleep(150);
  const r = await fetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${c}.json`, { headers: UA });
  if (!r.ok) { out[s] = null; console.log(s, "status", r.status); continue; }
  const j: any = await r.json();
  const g = j.facts?.["us-gaap"];
  if (!g) { out[s] = { facts: {} }; console.log(s, "no us-gaap"); continue; }
  const keep: any = {};
  for (const t of TAGS) if (g[t]?.units?.USD) keep[t] = { units: { USD: g[t].units.USD.map((x: any) => ({ start: x.start, end: x.end, val: x.val, form: x.form, filed: x.filed })) } };
  out[s] = { facts: { "us-gaap": keep } };
}
writeFileSync(DIR + "data/r7-facts.json", JSON.stringify(out));
console.log("done", Object.keys(out).length, "null", Object.values(out).filter((v) => !v).length);
