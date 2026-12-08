// Step 1: download the data once and save it locally (research only).
// Universe bars: loadSweepBars (checked, split-adjusted SIP). Total-return closes: loadTotalReturnCloses.
// QQQ / SPY: Alpaca provider, adjustment=all (total return) and split-only bars.
import { writeFileSync } from "node:fs";
import { allUSSymbols } from "../../../src/data/tickers.ts";
import { loadSweepBars, loadTotalReturnCloses, createAlpacaProvider, packBars } from "../../../src/lib/sweep/data.ts";

const OUT = new URL("./data/", import.meta.url).pathname;
// Saturday 2026-12-05 midday UTC -> last completed session = Friday 2026-12-04 (no data after the period).
const now = () => new Date("2026-12-05T17:00:00Z");
const getOrLoad = async (_k: string, _ttl: number, loader: () => Promise<any>) => ({ value: await loader(), asOf: Date.now() });
const opts = { now, getOrLoad: getOrLoad as any, kv: false };

const symbols = [...new Set(allUSSymbols.map((s) => s.toUpperCase()))].sort();
const bars = await loadSweepBars(symbols, opts);
const tr = await loadTotalReturnCloses(symbols, opts);
const universe: Record<string, any> = {};
for (const s of symbols) {
  const b = bars[s];
  universe[s] = { asOf: b.asOfSession, check: b.check, packed: packBars(b.bars) };
}
writeFileSync(OUT + "universe.json", JSON.stringify({ symbols, universe, tr }));
const prov = createAlpacaProvider({ now });
const etfTr = await prov.getTotalReturnCloses(["QQQ", "SPY"], "2025-06-01", "2026-12-04");
const etfBars = await prov.getDailyBarsMany(["QQQ", "SPY"], "2025-06-01", "2026-12-04");
writeFileSync(OUT + "etf.json", JSON.stringify({ tr: etfTr, bars: etfBars }));
const bad = symbols.filter((s) => !bars[s].check.ok);
console.log("symbols", symbols.length, "failed checks", bad.length, bad.map((s) => `${s}: ${(bars[s].check as any).reason}`));
console.log("last session", bars[symbols[0]].asOfSession, "QQQ tr last", etfTr.QQQ.at(-1), "SPY bars", etfBars.SPY.length);
