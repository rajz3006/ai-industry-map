// R4 data step (research only). Writes data/r4-etf-long.json (QQQ/SPY split-adjusted bars 2015-2026,
// same provider/adjustment as fetch.ts) and data/r4-earnings.json (Finnhub earnings dates per symbol).
// Does not touch any existing file.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createAlpacaProvider } from "../../../src/lib/sweep/data.ts";

const DIR = new URL("./", import.meta.url).pathname;
const now = () => new Date("2026-12-05T17:00:00Z");
if (!existsSync(DIR + "data/r4-etf-long.json")) {
  const prov = createAlpacaProvider({ now });
  const bars = await prov.getDailyBarsMany(["QQQ", "SPY"], "2015-01-01", "2026-12-04");
  writeFileSync(DIR + "data/r4-etf-long.json", JSON.stringify({ bars }));
  console.log("etf", bars.QQQ.length, bars.QQQ[0].date, bars.QQQ.at(-1).date);
}
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const key = process.env.FINNHUB_API_KEY;
const out: Record<string, string[]> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (const s of uni.symbols as string[]) {
  const dates = new Set<string>();
  for (const [from, to] of [["2020-01-01", "2022-12-31"], ["2023-01-01", "2024-12-31"], ["2025-01-01", "2026-12-31"]]) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(`https://finnhub.io/api/v1/calendar/earnings?symbol=${s}&from=${from}&to=${to}&token=${key}`);
      if (r.status === 429) { await sleep(5000); continue; }
      if (!r.ok) { console.log(s, from, "status", r.status); break; }
      const j: any = await r.json();
      for (const row of j.earningsCalendar ?? []) dates.add(row.date);
      break;
    }
    await sleep(1100);
  }
  out[s] = [...dates].sort();
  console.log(s, out[s].length, out[s][0], out[s].at(-1));
}
writeFileSync(DIR + "data/r4-earnings.json", JSON.stringify(out));
