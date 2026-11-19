#!/usr/bin/env node
// Earners-vs-borrowers screen for the 94 US-listed symbols in src/data/tickers.ts.
//
// Starts from the simple rule (FCF = operating cash flow - capex, TTM) and adds the checks the
// simple rule is missing:
//   1. Through-cycle record   - 5 fiscal years of FCF margin (min / median), peak-cycle flag.
//   2. Debt-service ability   - interest coverage, net debt / OCF, next-12-month maturities vs cash.
//   3. Off-debt obligations   - lease liabilities shown next to debt.
//   4. Payouts                - buybacks + dividends vs FCF (is the company borrowing to pay holders?).
//   5. Sector-matched tape    - returns minus the sub-sector median, over several windows, so
//                               "earners vs borrowers" is not just "semis vs utilities".
//   6. Provenance             - every field is V (read from a filing) or I (inferred by this script).
//
// Data: SEC EDGAR company facts (free, keyless) and Yahoo Finance daily closes.
// Usage: node scripts/earners-vs-borrowers.mjs [--cache=<dir>] [--out=reports]
// Nothing here is investment advice.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) ?? `--${k}=${d}`).split("=")[1];
const CACHE = arg("cache", path.join(tmpdir(), "aim-sec-cache"));
const OUT = path.resolve(ROOT, arg("out", "reports"));
mkdirSync(CACHE, { recursive: true });
mkdirSync(OUT, { recursive: true });

const UA = { "User-Agent": "ai-industry-map-research script", Accept: "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 864e5;

// ---------- universe ----------
const tickersSrc = readFileSync(path.join(ROOT, "src/data/tickers.ts"), "utf8");
const SYMBOLS = [
  ...new Set(
    [...tickersSrc.matchAll(/"symbol":\s*"([^"]+)",\s*"exchange":\s*"[^"]*",\s*"isUS":\s*true/g)].map((m) => m[1]),
  ),
];

// Sub-sector map (this script's own judgement, used only to compare like with like).
const SUB = {};
const put = (name, list) => list.split(" ").forEach((s) => (SUB[s] = name));
put("Mega-cap platforms", "GOOGL MSFT META AMZN ORCL AAPL");
put("AI lab / space", "SPCX");
put("Neocloud / GPU rental", "CRWV NBIS");
put("Crypto-to-AI hosts", "IREN APLD CIFR CORZ WULF HUT GLXY");
put("China platforms", "BABA BIDU TCEHY");
put("Chip designers", "NVDA AVGO AMD MRVL CBRS ARM QCOM INTC");
put("Foundry & packaging", "TSM ASX AMKR");
put("Memory & storage", "MU WDC SNDK STX");
put("Semi equipment", "ASML AMAT LRCX KLAC TER ENTG");
put("EDA software", "SNPS CDNS");
put("Interconnect silicon", "CRDO ALAB");
put("Components & connectivity", "APH TEL GLW COHR AAOI FN TTMI MPWR");
put("Servers & networking", "DELL SMCI HPE CSCO ANET");
put("Contract manufacturers", "JBL SANM CLS");
put("Electrical / thermal / building", "ETN VRT TT JCI MOD GNRC");
put("Specialty contractors", "FIX EME PWR");
put("Power gen / nuclear", "GEV CEG VST TLN BE OKLO CCJ");
put("Regulated utilities", "NEE D ETR AEP");
put("Engines & machinery", "CMI CAT");
put("Data-center REITs", "EQIX DLR IRM");
put("Financials", "GS APO BX BLK KKR OWL BN BLK");
put("China data centers", "GDS VNET");
const SPECIAL = new Set("GS APO BX BLK KKR OWL EQIX DLR IRM NEE D ETR AEP".split(" "));

// ---------- SEC fetch ----------
async function getJson(url, cacheFile) {
  const f = path.join(CACHE, cacheFile);
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { headers: UA });
    if (r.ok) {
      const text = await r.text();
      writeFileSync(f, text);
      await sleep(130);
      return JSON.parse(text);
    }
    if (r.status === 404) return null;
    await sleep(1500 * (i + 1));
  }
  return null;
}
const tickerMap = await getJson("https://www.sec.gov/files/company_tickers.json", "company_tickers.json");
const CIK = {};
for (const v of Object.values(tickerMap)) CIK[v.ticker] = String(v.cik_str).padStart(10, "0");

// ---------- fact helpers ----------
const ANNUAL_FORMS = new Set(["10-K", "10-K/A", "20-F", "20-F/A", "40-F", "40-F/A"]);
// 8-K recasts reuse the same periods with different segment/recast values and would overwrite 10-K facts.
const PERIODIC_FORMS = new Set([...ANNUAL_FORMS, "10-Q", "10-Q/A"]);
const days = (a, b) => (new Date(b) - new Date(a)) / DAY;

/** Duration facts merged across tags (earlier tag wins a period), deduped by start|end. */
function flows(g, tags, unit = "USD") {
  const seen = new Map();
  for (const t of tags) {
    for (const x of g[t]?.units?.[unit] ?? []) {
      if (!x.start || !PERIODIC_FORMS.has(x.form)) continue;
      const k = `${x.start}|${x.end}`;
      const prev = seen.get(k);
      if (!prev || (prev.tag === t && x.filed > prev.filed)) seen.set(k, { start: x.start, end: x.end, val: x.val, form: x.form, filed: x.filed, tag: t });
    }
  }
  return [...seen.values()];
}
/** Point-in-time facts merged across tags, deduped by end. */
function instants(g, tags, unit = "USD") {
  const seen = new Map();
  for (const t of tags) {
    for (const x of g[t]?.units?.[unit] ?? []) {
      if (x.start || !PERIODIC_FORMS.has(x.form)) continue;
      const prev = seen.get(x.end);
      if (!prev || (prev.tag === t && x.filed > prev.filed)) seen.set(x.end, { end: x.end, val: x.val, filed: x.filed, tag: t });
    }
  }
  return [...seen.values()].sort((a, b) => (a.end < b.end ? 1 : -1));
}
function ttm(arr) {
  if (!arr.length) return null;
  const latestEnd = arr.reduce((m, x) => (x.end > m ? x.end : m), "");
  const atEnd = arr.filter((x) => x.end === latestEnd);
  const ytd = atEnd.reduce((m, x) => (days(x.start, x.end) > days(m.start, m.end) ? x : m));
  const d = days(ytd.start, ytd.end);
  if (d >= 340 && d <= 380) return { v: ytd.val, end: latestEnd, how: "FY" };
  const fy = arr
    .filter((x) => {
      const dd = days(x.start, x.end);
      return dd >= 340 && dd <= 380 && Math.abs(days(x.end, ytd.start)) <= 10;
    })
    .sort((a, b) => (a.end < b.end ? 1 : -1))[0];
  const prior = arr.find((x) => Math.abs(days(x.start, x.end) - d) <= 10 && Math.abs(days(x.end, ytd.end) - 365) <= 12);
  if (!fy || !prior) return null;
  return { v: fy.val + ytd.val - prior.val, end: latestEnd, how: "TTM" };
}
function annual(arr, n = 5) {
  const m = new Map();
  for (const x of arr) {
    const dd = days(x.start, x.end);
    if (dd < 340 || dd > 380 || !ANNUAL_FORMS.has(x.form)) continue;
    if (!m.has(x.end) || x.filed > m.get(x.end).filed) m.set(x.end, x);
  }
  return [...m.values()].sort((a, b) => (a.end < b.end ? -1 : 1)).slice(-n);
}
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};

const T = {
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
};

function debtAt(inst, end) {
  const at = (tags) => inst(tags).find((x) => x.end === end)?.val;
  const total = at(T.debtTotal);
  if (total != null) return total;
  const nc = at(T.debtNoncurrent);
  if (nc == null) return null;
  return nc + (at(T.debtCurrent) ?? 0) + (at(T.shortBorrow) ?? 0);
}

function analyse(sym, facts) {
  const g = facts?.facts?.["us-gaap"];
  if (!g) return { sym, status: "no-us-gaap" };
  const F = (k) => flows(g, T[k]);
  const I = (tags) => instants(g, tags);
  const instCache = new Map();
  const inst = (tags) => {
    const key = tags.join("|");
    if (!instCache.has(key)) instCache.set(key, instants(g, tags));
    return instCache.get(key);
  };

  const ocfArr = F("ocf");
  const ocf = ttm(ocfArr);
  const rev = ttm(F("rev"));
  if (!ocf || !rev) return { sym, status: "no-usd-cashflow" };
  const capexArr = F("capex");
  const capexT = ttm(capexArr);
  const capex = capexT ? capexT.v : null;
  const opinc = ttm(F("opinc"));
  const ni = ttm(F("ni"));
  const int = ttm(F("interest"));
  const bb = ttm(F("buyback"));
  const dv = ttm(F("dividends"));
  const ageDays = (Date.now() - new Date(ocf.end)) / DAY;

  // 5-year record (fiscal years)
  const revA = annual(F("rev"), 6);
  const ocfA = annual(ocfArr, 6);
  const capA = annual(capexArr, 6);
  const rec = [];
  for (const o of ocfA) {
    const r = revA.find((x) => x.end === o.end);
    const c = capA.find((x) => x.end === o.end);
    if (!r || r.val <= 0) continue;
    const fcf = o.val - (c?.val ?? 0);
    rec.push({ end: o.end, fcf, margin: fcf / r.val });
  }
  const rec5 = rec.slice(-5);

  // balance sheet
  const debtDates = [...new Set([...T.debtTotal, ...T.debtNoncurrent].flatMap((t) => (g[t]?.units?.USD ?? []).filter((x) => !x.start).map((x) => x.end)))].sort().reverse();
  let debt = null, debtEnd = null;
  for (const d of debtDates.slice(0, 6)) {
    const v = debtAt(inst, d);
    if (v != null) { debt = v; debtEnd = d; break; }
  }
  let debtPrev = null;
  if (debtEnd) {
    const target = new Date(debtEnd).getTime() - 182 * DAY;
    const near = debtDates.map((d) => ({ d, off: Math.abs(new Date(d) - target) })).sort((a, b) => a.off - b.off)[0];
    if (near && near.off <= 45 * DAY) debtPrev = debtAt(inst, near.d);
  }
  const cashV = inst(T.cash)[0]?.val ?? 0;
  const stiV = inst(T.sti)[0]?.val ?? 0;
  const cash = cashV + stiV;
  const interestVal = int?.v ?? null;
  let debtInferredZero = false;
  if (debt == null && (interestVal == null || Math.abs(interestVal) < 0.01 * Math.max(ocf.v, 1))) { debt = 0; debtInferredZero = true; }
  const maturity12 = inst(T.maturity12)[0]?.val ?? null;
  const lease = (inst(T.opLease)[0]?.val ?? 0) + (inst(T.finLease)[0]?.val ?? 0);

  return {
    sym, status: "ok", asOf: ocf.end, stale: ageDays > 200, how: ocf.how,
    rev: rev.v, ocf: ocf.v, capex, capexMissing: capex == null,
    fcf: ocf.v - (capex ?? 0), opinc: opinc?.v ?? null, ni: ni?.v ?? null, interest: interestVal,
    buyback: bb?.v ?? 0, dividends: dv?.v ?? 0,
    debt, debtInferredZero, debtPrev, debtEnd, cash, maturity12, lease,
    rec5,
  };
}

// ---------- classification ----------
function classify(a) {
  if (SPECIAL.has(a.sym)) return { base: "Special", tier: "Special (FCF screen does not apply)" };
  if (a.status !== "ok") return { base: "Not screened", tier: "Not screened" };
  const margin = a.fcf / a.rev;
  a.margin = margin;
  const nd = a.debt == null ? null : a.debt - a.cash;
  a.netDebt = nd;
  a.ndOcf = nd == null || a.ocf <= 0 ? null : nd / a.ocf;
  const netCash = nd != null && nd <= 0;
  let base;
  // |margin| < 1% is treated as break-even ("Stretched"), not a borrower: the sign of a rounding-size FCF means nothing.
  if (a.fcf > 0 || margin > -0.01) base = a.fcf > 0 && margin >= 0.15 && (netCash || (a.ndOcf != null && a.ndOcf < 1)) ? "Earner-fortress" : margin >= 0.05 ? "Earner" : "Stretched";
  else base = a.ocf <= 0 || (a.ni != null && a.ni < 0) ? "Borrower, pre-profit" : "Borrower, debt-funded";

  // enhanced checks
  const t = {};
  const rec = a.rec5;
  a.nYears = rec.length;
  if (rec.length >= 3) {
    t.F1 = rec.every((r) => r.fcf > 0);
    a.minMargin = Math.min(...rec.map((r) => r.margin));
    a.medMargin = median(rec.map((r) => r.margin));
    t.F2 = a.minMargin >= 0.05;
  }
  if (a.interest != null && a.interest > 0 && a.opinc != null) { a.coverage = a.opinc / a.interest; t.F3 = a.coverage >= 8; }
  else if (a.debt === 0 || (a.interest != null && a.interest <= 0.01 * a.ocf)) t.F3 = true;
  if (nd != null) t.F4 = netCash || (a.ocf > 0 && nd / a.ocf <= 1.5);
  if (a.maturity12 != null) t.F5 = a.maturity12 <= a.cash;
  a.tests = t;
  const vals = Object.values(t);
  a.nTests = vals.length;
  a.nFail = vals.filter((v) => v === false).length;
  a.grade = vals.length >= 4 ? (a.nFail === 0 ? "A" : a.nFail === 1 ? "B" : "C") : "?";
  a.peak = a.medMargin != null && margin > 0.1 && margin > 1.5 * a.medMargin;
  a.shortHistory = rec.length < 3;
  a.payout = a.buyback + a.dividends;
  a.payoutOverFcf = a.fcf > 0 ? a.payout > a.fcf : a.payout > 0;
  a.leaseAdjNdOcf = nd == null || a.ocf <= 0 ? null : (nd + a.lease) / a.ocf;
  a.debtChange = a.debt != null && a.debtPrev != null ? a.debt - a.debtPrev : null;

  let tier;
  if (base === "Stretched") tier = "Stretched (capex eats the cash)";
  else if (base.startsWith("Borrower")) tier = base;
  else if (t.F3 === false || t.F4 === false) tier = "Earner, leveraged";
  else if (a.shortHistory) tier = "Earner, short history";
  else if (a.peak) tier = "Earner, peak-cycle risk";
  else if (a.grade === "A" || a.grade === "B") tier = "Durable earner";
  else tier = "Earner, mixed record";
  return { base, tier };
}

// ---------- prices ----------
async function closes(sym) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=6mo&interval=1d`, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) return null;
  const j = await r.json();
  const res = j.chart?.result?.[0];
  if (!res) return null;
  const px = res.indicators.quote[0].close;
  const ts = res.timestamp;
  const rows = ts.map((t, i) => ({ t, c: px[i] })).filter((x) => x.c != null);
  return { rows, price: res.meta.regularMarketPrice, time: res.meta.regularMarketTime };
}
const WINDOWS = { "1w": 5, "2w": 10, "1m": 21, "3m": 63 };
const ANCHOR = arg("anchor", "2026-10-30");
const ANCHOR_KEY = `since ${ANCHOR}`;

// ---------- run ----------
const results = [];
for (const s of SYMBOLS) {
  let a;
  if (!CIK[s]) a = { sym: s, status: "no-cik" };
  else {
    const facts = await getJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${CIK[s]}.json`, `facts-${s}.json`);
    a = facts ? analyse(s, facts) : { sym: s, status: "no-facts" };
  }
  a.sub = SUB[s] ?? "Other";
  Object.assign(a, classify(a));
  const px = await closes(s);
  if (px && px.rows.length > 64) {
    const last = px.rows[px.rows.length - 1].c;
    a.price = px.price ?? last;
    a.priceTime = px.time;
    a.ret = {};
    for (const [k, n] of Object.entries(WINDOWS)) a.ret[k] = (a.price / px.rows[px.rows.length - 1 - n].c - 1) * 100;
    // fixed-date window, so results can be compared with a hand-picked start date
    const anchorTs = new Date(`${ANCHOR}T21:00:00Z`).getTime() / 1000;
    const base = [...px.rows].reverse().find((r) => r.t <= anchorTs);
    if (base) a.ret[`since ${ANCHOR}`] = (a.price / base.c - 1) * 100;
  }
  results.push(a);
  process.stderr.write(`${s} ${a.tier}\n`);
}

// sector-matched returns
const bySub = {};
for (const a of results) if (a.ret) (bySub[a.sub] ??= []).push(a);
for (const list of Object.values(bySub)) {
  if (list.length < 3) continue;
  for (const k of [...Object.keys(WINDOWS), ANCHOR_KEY]) {
    const have = list.filter((x) => x.ret[k] != null);
    const m = median(have.map((x) => x.ret[k]));
    for (const x of have) (x.rel ??= {})[k] = x.ret[k] - m;
  }
}

// ---------- report ----------
const B = (x, d = 1) => (x == null ? "n/a" : `${x < 0 ? "-" : ""}$${(Math.abs(x) / 1e9).toFixed(d)}B`);
const P = (x, d = 0) => (x == null ? "n/a" : `${(x * 100).toFixed(d)}%`);
const R = (x) => (x == null ? "n/a" : `${x >= 0 ? "+" : ""}${x.toFixed(1)}%`);
const X = (x) => (x == null ? "n/a" : `${x.toFixed(1)}x`);
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const today = new Date().toISOString().slice(0, 10);
const TIERS = ["Durable earner", "Earner, mixed record", "Earner, peak-cycle risk", "Earner, short history", "Earner, leveraged", "Stretched (capex eats the cash)", "Borrower, debt-funded", "Borrower, pre-profit", "Special (FCF screen does not apply)", "Not screened"];
const BASES = ["Earner-fortress", "Earner", "Stretched", "Borrower, debt-funded", "Borrower, pre-profit", "Special", "Not screened"];
const ok = results.filter((a) => a.status === "ok" && a.base !== "Special");

let md = `# Earners vs Borrowers v2 — the ${SYMBOLS.length} US-listed map symbols\n\nGenerated ${today} by \`scripts/earners-vs-borrowers.mjs\`. Source: SEC EDGAR company facts (TTM to each company's latest filed quarter) and Yahoo Finance daily closes. Not investment advice.\n\n`;
md += `**Provenance.** **V** = read from a filing. **I** = inferred by the script (flagged where used). Tier labels, peak flag, grade and sub-sector are I. Raw cash-flow, debt, lease and interest numbers are V.\n\n`;
md += `## Rules\n\n- **FCF** = operating cash flow − capex (TTM). **Margin** = FCF / revenue. **Net debt** = total debt − cash and short-term investments.\n- **Original groups** (kept so the two versions can be compared): Earner-fortress (margin ≥ 15% and net cash or net debt/OCF < 1), Earner (margin ≥ 5%), Stretched (FCF > 0, margin < 5%), Borrower debt-funded (FCF < 0, OCF > 0, profitable), Borrower pre-profit (FCF < 0 and OCF ≤ 0 or net loss).\n- **Added tests** (a name passes or fails each one it has data for): F1 FCF positive in every one of the last 3–5 fiscal years · F2 worst fiscal-year FCF margin ≥ 5% · F3 interest coverage (operating income / interest) ≥ 8x, or no meaningful interest · F4 net debt ≤ 1.5x OCF, or net cash · F5 next-12-month debt maturities ≤ cash.\n- **Grade:** A = all tests pass, B = one fails, C = two or more fail, ? = fewer than 4 tests have data.\n- **Peak flag (I):** TTM margin > 10% and > 1.5x the median fiscal-year margin. **Short history:** fewer than 3 fiscal years of data.\n- **v2 tier:** Stretched / Borrower tiers stay as before. Among FCF-positive names: *leveraged* if F3 or F4 fails; else *short history*; else *peak-cycle risk*; else *durable* if grade A/B; else *mixed record*.\n- **Special** (banks, asset managers, REITs, regulated utilities) and non-USD / non-us-gaap filers are not screened.\n\n`;

md += `## 1. Counts by v2 tier\n\n| Tier | n | OCF | Capex | FCF | Net debt (known) |\n|---|---|---|---|---|---|\n`;
for (const t of TIERS) {
  const g = results.filter((a) => a.tier === t);
  if (!g.length) continue;
  const scr = g.filter((a) => a.status === "ok" && a.base !== "Special");
  const nd = scr.filter((a) => a.netDebt != null);
  md += `| ${t} | ${g.length} | ${scr.length ? B(scr.reduce((s, a) => s + a.ocf, 0), 0) : "—"} | ${scr.length ? B(scr.reduce((s, a) => s + (a.capex ?? 0), 0), 0) : "—"} | ${scr.length ? B(scr.reduce((s, a) => s + a.fcf, 0), 0) : "—"} | ${nd.length ? B(nd.reduce((s, a) => s + a.netDebt, 0), 0) : "—"} |\n`;
}
md += `\n## 2. Who moved: original group → v2 tier\n\n| Original group | → v2 tier | Symbols |\n|---|---|---|\n`;
for (const b of BASES) for (const t of TIERS) {
  const g = results.filter((a) => a.base === b && a.tier === t);
  if (g.length) md += `| ${b} | ${t} | ${g.map((a) => a.sym).join(" ")} |\n`;
}

md += `\n## 3. Durable earners (V numbers; tier is I) — sorted by FCF margin\n\n| Symbol | Sub-sector | Rev | FCF | Margin | 5-yr min / median | Coverage | Net debt / OCF | Leases | Pays out vs FCF | Grade |\n|---|---|---|---|---|---|---|---|---|---|---|\n`;
for (const a of results.filter((x) => x.tier === "Durable earner").sort((x, y) => y.margin - x.margin))
  md += `| ${a.sym} | ${a.sub} | ${B(a.rev)} | ${B(a.fcf)} | ${P(a.margin)} | ${P(a.minMargin)} / ${P(a.medMargin)} | ${a.coverage ? X(a.coverage) : "no debt cost"} | ${a.ndOcf == null ? "n/a" : a.netDebt <= 0 ? "net cash" : X(a.ndOcf)} | ${B(a.lease)} | ${B(a.payout)} / ${B(a.fcf)} | ${a.grade} |\n`;

md += `\n## 4. Deficit concentration (FCF < 0)\n\n`;
const neg = ok.filter((a) => a.fcf < 0).sort((x, y) => x.fcf - y.fcf);
const negSum = neg.reduce((s, a) => s + a.fcf, 0);
md += `| Symbol | FCF | Share of total deficit | Debt (V) | Debt change last ~2 quarters (V) | Funding inference (I) |\n|---|---|---|---|---|---|\n`;
for (const a of neg)
  md += `| ${a.sym} | ${B(a.fcf)} | ${P(a.fcf / negSum)} | ${a.debtInferredZero ? "none (I)" : B(a.debt)} | ${a.debtChange == null ? "n/a" : B(a.debtChange)} | ${a.debtChange != null && a.debtChange > 0 ? "debt rose — use of proceeds NOT verified" : a.netDebt != null && a.netDebt < 0 ? "net cash — equity/cash funded" : "n/a"} |\n`;
md += `\nTotal deficit across ${neg.length} names: ${B(negSum, 0)}.\n`;

md += `\n## 5. Sector-matched tape\n\nReturn minus the median return of the same sub-sector (sub-sectors with ≥ 3 priced names). Positive = beat its own peers. Windows are trading days to the latest quote, not a hand-picked start date.\n\n`;
md += `The "since ${ANCHOR}" window reproduces a hand-picked start (the day before the Nov 5 drop) so it can be compared with the fixed windows.\n\n`;
md += `| v2 tier | n | rel 1w | rel 2w | rel 1m | rel 3m | rel since ${ANCHOR} | raw 2w | raw 3m | raw since ${ANCHOR} |\n|---|---|---|---|---|---|---|---|---|---|\n`;
for (const t of TIERS) {
  const g = results.filter((a) => a.tier === t && a.rel);
  if (g.length < 2) continue;
  const m = (k, src) => mean(g.filter((a) => a[src][k] != null).map((a) => a[src][k]));
  md += `| ${t} | ${g.length} | ${R(m("1w", "rel"))} | ${R(m("2w", "rel"))} | ${R(m("1m", "rel"))} | ${R(m("3m", "rel"))} | ${R(m(ANCHOR_KEY, "rel"))} | ${R(m("2w", "ret"))} | ${R(m("3m", "ret"))} | ${R(m(ANCHOR_KEY, "ret"))} |\n`;
}
md += `\n### Same sub-sector, different balance sheet (median raw return)\n\n| Sub-sector | Group A | 2w | 3m | Group B | 2w | 3m |\n|---|---|---|---|---|---|---|\n`;
const GOOD = new Set(["Durable earner", "Earner, mixed record", "Earner, peak-cycle risk", "Earner, short history"]);
const BAD = new Set(["Earner, leveraged", "Stretched (capex eats the cash)", "Borrower, debt-funded", "Borrower, pre-profit"]);
for (const [sub, list] of Object.entries(bySub)) {
  const a = list.filter((x) => GOOD.has(x.tier)), b = list.filter((x) => BAD.has(x.tier));
  if (a.length && b.length)
    md += `| ${sub} | earners (${a.map((x) => x.sym).join(" ")}) | ${R(median(a.map((x) => x.ret["2w"])))} | ${R(median(a.map((x) => x.ret["3m"])))} | leveraged/borrowers (${b.map((x) => x.sym).join(" ")}) | ${R(median(b.map((x) => x.ret["2w"])))} | ${R(median(b.map((x) => x.ret["3m"])))} |\n`;
}

md += `\n## 6. Full table\n\n| Symbol | Sub-sector | Price | v2 tier | Orig. | As of | Rev | FCF | Margin | Min/med 5y | Cover | ND/OCF | Lease-adj ND/OCF | 2w | 3m |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n`;
for (const a of results) {
  if (a.status !== "ok" || a.base === "Special") { md += `| ${a.sym} | ${a.sub} | ${a.price ? "$" + a.price.toFixed(2) : "n/a"} | ${a.tier}${a.status !== "ok" && a.base !== "Special" ? ` (${a.status})` : ""} | ${a.base} | — | — | — | — | — | — | — | — | ${R(a.ret?.["2w"])} | ${R(a.ret?.["3m"])} |\n`; continue; }
  md += `| ${a.sym} | ${a.sub} | $${a.price?.toFixed(2) ?? "n/a"} | ${a.tier} | ${a.base} | ${a.asOf}${a.stale ? " (stale)" : ""} | ${B(a.rev)} | ${B(a.fcf)}${a.capexMissing ? "*" : ""} | ${P(a.margin)} | ${P(a.minMargin)}/${P(a.medMargin)} | ${a.coverage ? X(a.coverage) : "—"} | ${a.ndOcf == null ? "n/a" : a.netDebt <= 0 ? "net cash" : X(a.ndOcf)} | ${a.leaseAdjNdOcf == null ? "n/a" : a.netDebt + a.lease <= 0 ? "net cash" : X(a.leaseAdjNdOcf)} | ${R(a.ret?.["2w"])} | ${R(a.ret?.["3m"])} |\n`;
}
md += `\n\\* no capex line found in filings — FCF equals OCF (overstated).\n\n## Data caveats\n\n- Non-USD or non-us-gaap filers (e.g. TSM, ASML, BABA, BIDU, GDS, VNET) and Tencent are not screened, not approximated with FX.\n- Debt is the latest balance-sheet total from filing tags; names with no debt tag and ~zero interest are treated as no debt (I). Lease liabilities are shown but not added to debt in the tier rules.\n- Capex is PP&E purchases only; acquisitions and finance-lease principal are not capex here.\n- "Funding inference" and every tier label are inferences, not statements from the companies.\n- Sub-sector map is the script's own judgement (see top of the script).\n`;

const stem = `earners-vs-borrowers-v2-${today}`;
writeFileSync(path.join(OUT, `${stem}.md`), md);
writeFileSync(path.join(OUT, `${stem}.json`), JSON.stringify(results, null, 1));
console.log(`wrote ${path.join(OUT, stem)}.md`);
