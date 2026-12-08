// R7.1: point-in-time "Durable earner" list per test year. Runs the app's own screenCompany
// (src/lib/balanceScreen/compute.ts, unchanged) on EDGAR facts filtered to those FILED before Jan 1
// of the test year (the real filing date of each fact; no 75-day assumption needed). Special symbols
// are skipped as in service.ts. Writes data/r7-pit-lists.json.
import { readFileSync, writeFileSync } from "node:fs";
import { screenCompany, SPECIAL_SYMBOLS } from "../../../src/lib/balanceScreen/compute.ts";
const DIR = new URL("./", import.meta.url).pathname;
const facts = JSON.parse(readFileSync(DIR + "data/r7-facts.json", "utf8"));
const report: any[] = Object.values(JSON.parse(readFileSync(DIR + "../../../reports/earners-vs-borrowers-v2-2026-11-19.json", "utf8")));
const TODAY20 = report.filter((r) => r.tier === "Durable earner").map((r) => r.sym).sort();
const filtered = (f: any, cutoff: string) => {
  if (!f) return null;
  const g: any = {};
  for (const [t, v] of Object.entries<any>(f.facts["us-gaap"] ?? {})) g[t] = { units: { USD: v.units.USD.filter((x: any) => x.filed < cutoff) } };
  return { facts: { "us-gaap": g } };
};
const out: any = { today20: TODAY20, years: {} };
for (const [label, cutoff] of [["2024", "2024-01-01"], ["2025", "2025-01-01"], ["2026", "2026-01-01"], ["now", "2026-11-20"]]) {
  const tiers: Record<string, string> = {};
  for (const s of Object.keys(facts)) {
    if (SPECIAL_SYMBOLS.has(s)) { tiers[s] = "Special"; continue; }
    const f = filtered(facts[s], cutoff);
    const o = f && Object.keys(f.facts["us-gaap"]).length ? screenCompany(s, f, Date.parse(cutoff)) : { ok: false as const, tier: "Not screened" };
    tiers[s] = o.ok ? o.result.tier : "Not screened";
  }
  const durable = Object.keys(tiers).filter((s) => tiers[s] === "Durable earner").sort();
  out.years[label] = { cutoff, durable, tiers };
  console.log(label, durable.length, durable.join(" "));
  console.log("   added vs today20:", durable.filter((s) => !TODAY20.includes(s)).join(" ") || "-", "| missing:", TODAY20.filter((s) => !durable.includes(s)).map((s) => `${s}(${tiers[s]})`).join(" ") || "-");
}
writeFileSync(DIR + "data/r7-pit-lists.json", JSON.stringify(out, null, 1));
