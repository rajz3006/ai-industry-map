// Research R3: the R1/R2 rules on only the 20 "Durable earner" stocks (copy of r2.ts logic).
// Universe = tier "Durable earner" in reports/earners-vs-borrowers-v2-2026-11-19.json.
// Reads data/universe.json, data/etf.json and data/events.json (written by backtest.ts).
// Writes equity-R3-<run>.csv, r3-results.json.
//
// Day order at session d: (1) exits decided at the close of d−1 fill at the open of d
// (filter sells everything, else trailing stops), (2) filter back on → (b-rebuy) buys back the
// stocks the filter sold, (3) new signals with entry d (R1 rules: free slot → buy; full → rotation
// rule), skipped while the filter is off, (4) mark at the close of d, then decide tomorrow's exits.
import { readFileSync, writeFileSync } from "node:fs";
import { unpackBars } from "../../../src/lib/sweep/data.ts";
import type { SweepBar } from "../../../src/lib/sweep/types.ts";
import { equalWeightBuyAndHold } from "../../../src/lib/sweep/portfolio.ts";

const DIR = new URL("./", import.meta.url).pathname;
const START = "2026-01-02";
const END = "2026-12-04";
const START_EQ = 100_000;
const SLIP = 5 / 10_000;
const MAX_HOLD = 5;
const SLOT = 0.2;

const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const etf = JSON.parse(readFileSync(DIR + "data/etf.json", "utf8"));
interface Ev { type: "A" | "B"; symbol: string; entryDate: string; riskAtr: number; dispRvol: number }
const tiers = JSON.parse(readFileSync(DIR + "../../../reports/earners-vs-borrowers-v2-2026-11-19.json", "utf8")) as { sym: string; tier: string }[];
const DURABLE = new Set(tiers.filter((t) => t.tier === "Durable earner").map((t) => t.sym));
// Signals are computed per symbol (backtest.ts), so filtering the full list to the 20 is exact.
const events: Ev[] = (JSON.parse(readFileSync(DIR + "data/events.json", "utf8")) as Ev[]).filter((e) => DURABLE.has(e.symbol));
const barsBy: Record<string, SweepBar[]> = {};
for (const s of uni.symbols) if (uni.universe[s].check.ok) barsBy[s] = unpackBars(uni.universe[s].packed);
const barMap: Record<string, Map<string, SweepBar>> = {};
for (const s of Object.keys(barsBy)) barMap[s] = new Map(barsBy[s].map((b) => [b.date, b]));
const calendar: string[] = (etf.bars.SPY as SweepBar[]).map((b) => b.date).filter((d) => d >= START && d <= END);
const lastCloseBefore = (sym: string, date: string): number => {
  const bars = barsBy[sym];
  let lo = 0, hi = bars.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].date < date) (ans = mid), (lo = mid + 1);
    else hi = mid - 1;
  }
  return bars[ans].close;
};
const closeOn = (sym: string, d: string) => barMap[sym].get(d)?.close ?? lastCloseBefore(sym, d);
const openOn = (sym: string, d: string) => barMap[sym].get(d)?.open ?? lastCloseBefore(sym, d);
const rank = (a: Ev, b: Ev) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol);

// QQQ split-adjusted closes and "filter on" at each close: close ≥ SMA(N) (on = buys allowed).
const qqq = etf.bars.QQQ as SweepBar[];
function filterOnByDate(n: number): Map<string, boolean> {
  const m = new Map<string, boolean>();
  for (let i = n - 1; i < qqq.length; i++) {
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += qqq[j].close;
    m.set(qqq[i].date, qqq[i].close >= s / n);
  }
  return m;
}

interface Cfg { name: string; type: "A" | "B"; rule: 1 | 2; trail?: number; filterN?: number; rebuy?: boolean }
interface Pos { symbol: string; entryDate: string; entryFill: number; shares: number; maxClose: number; lastClose: number }

function maxDD(eq: number[]) {
  let peak = -Infinity, dd = 0;
  for (const v of eq) (peak = Math.max(peak, v)), (dd = Math.max(dd, (peak - v) / peak));
  return +(dd * 100).toFixed(2);
}

function run(cfg: Cfg) {
  const evs = events.filter((e) => e.type === cfg.type);
  const byEntry = new Map<string, Ev[]>();
  for (const e of evs) byEntry.set(e.entryDate, [...(byEntry.get(e.entryDate) ?? []), e]);
  const fOn = cfg.filterN ? filterOnByDate(cfg.filterN) : null;
  let cash = START_EQ;
  const held: Pos[] = [];
  let buys = 0, sells = 0, rotations = 0, trailExits = 0, rebuys = 0, filterOffs = 0, filterOns = 0;
  const skipped = { held: 0, noLoser: 0, noCash: 0, allBoughtToday: 0, filterOff: 0 };
  const curve: { date: string; equity: number; cash: number; holdings: string }[] = [];
  const sellLog: { date: string; symbol: string; reason: string; retPct: number }[] = [];
  const pnlBy = new Map<string, number>();
  let equityPrev = START_EQ;
  let pendingTrail: Set<string> = new Set();
  let pendingFilterSell = false;
  let pendingRebuy: string[] | null = null;
  let filterSold: string[] = [];
  // Filter state known at the previous close (start: state at the Dec 31 2025 close).
  const prevSession = qqq.filter((b) => b.date < START).at(-1)!.date;
  let onPrev = fOn ? (fOn.get(prevSession) as boolean) : true;

  const sell = (p: Pos, d: string, reason: string) => {
    const px = openOn(p.symbol, d) * (1 - SLIP);
    cash += p.shares * px;
    held.splice(held.indexOf(p), 1);
    sells++;
    sellLog.push({ date: d, symbol: p.symbol, reason, retPct: +((px / p.entryFill - 1) * 100).toFixed(2) });
    pnlBy.set(p.symbol, (pnlBy.get(p.symbol) ?? 0) + p.shares * (px - p.entryFill));
  };
  const buy = (sym: string, d: string): boolean => {
    const amount = Math.min(SLOT * equityPrev, cash);
    if (amount < 1) return false;
    const fill = openOn(sym, d) * (1 + SLIP);
    held.push({ symbol: sym, entryDate: d, entryFill: fill, shares: amount / fill, maxClose: -Infinity, lastClose: fill });
    cash -= amount;
    buys++;
    return true;
  };

  for (const d of calendar) {
    // 1. Exits at the open.
    if (pendingFilterSell) {
      filterSold = held.map((p) => p.symbol);
      for (const p of [...held]) sell(p, d, "filter");
      pendingFilterSell = false;
    } else {
      for (const p of [...held]) if (pendingTrail.has(p.symbol)) (sell(p, d, "trail"), trailExits++);
    }
    pendingTrail = new Set();
    // 2. Rebuy after the filter turns back on.
    if (pendingRebuy) {
      for (const sym of pendingRebuy.slice(0, MAX_HOLD)) if (held.length < MAX_HOLD && !held.some((p) => p.symbol === sym) && buy(sym, d)) rebuys++;
      pendingRebuy = null;
    }
    // 3. New signals.
    for (const ev of (byEntry.get(d) ?? []).sort(rank)) {
      if (!onPrev) {
        skipped.filterOff++;
        continue;
      }
      if (held.some((p) => p.symbol === ev.symbol)) {
        skipped.held++;
        continue;
      }
      if (held.length >= MAX_HOLD) {
        const cands = held.filter((p) => p.entryDate !== d);
        if (!cands.length) {
          skipped.allBoughtToday++;
          continue;
        }
        let weakest = cands[0], wr = Infinity;
        for (const p of cands) {
          const r = lastCloseBefore(p.symbol, d) / p.entryFill - 1;
          if (r < wr) (wr = r), (weakest = p);
        }
        if (cfg.rule === 1 && !(wr < 0)) {
          skipped.noLoser++;
          continue;
        }
        sell(weakest, d, "rotation");
        rotations++;
      }
      if (!buy(ev.symbol, d)) skipped.noCash++;
    }
    // 4. Mark at the close; decide tomorrow's exits from today's close.
    let eq = cash;
    for (const p of held) {
      p.lastClose = closeOn(p.symbol, d);
      p.maxClose = Math.max(p.maxClose, p.lastClose);
      eq += p.shares * p.lastClose;
      if (cfg.trail && p.lastClose < (1 - cfg.trail) * p.maxClose) pendingTrail.add(p.symbol);
    }
    curve.push({ date: d, equity: eq, cash, holdings: held.map((p) => p.symbol).join("|") });
    equityPrev = eq;
    if (fOn) {
      const on = fOn.get(d) ?? onPrev;
      if (onPrev && !on) {
        filterOffs++;
        pendingFilterSell = held.length > 0;
        if (!pendingFilterSell) filterSold = [];
      }
      if (!onPrev && on) {
        filterOns++;
        if (cfg.rebuy && filterSold.length) pendingRebuy = filterSold;
        filterSold = [];
      }
      onPrev = on;
    }
  }
  writeFileSync(
    DIR + `equity-R3-${cfg.name}.csv`,
    ["date,equity,cash,holdings"].concat(curve.map((c) => `${c.date},${c.equity.toFixed(2)},${c.cash.toFixed(2)},${c.holdings}`)).join("\n") + "\n",
  );
  const endEq = curve.at(-1)!.equity;
  for (const p of held) pnlBy.set(p.symbol, (pnlBy.get(p.symbol) ?? 0) + p.shares * (p.lastClose - p.entryFill));
  const pnlSorted = [...pnlBy.entries()].sort((a, b) => b[1] - a[1]).map(([sym, v]) => [sym, Math.round(v)]);
  const avgInvestedPct = +((curve.reduce((a, c) => a + (c.equity - c.cash) / c.equity, 0) / curve.length) * 100).toFixed(1);
  const hi = curve.reduce((a, b) => (b.equity > a.equity ? b : a));
  // Drop from the high to the Nov 20 low (the R1 trough) and the value on Oct 2 / Nov 20.
  const at = (date: string) => Math.round(curve.find((c) => c.date === date)!.equity);
  return {
    name: cfg.name,
    endValue: Math.round(endEq),
    returnPct: +((endEq / START_EQ - 1) * 100).toFixed(2),
    maxDDPct: maxDD(curve.map((c) => c.equity)),
    high: Math.round(hi.equity),
    highDate: hi.date,
    valueNov20: at("2026-11-20"),
    valueOct6: at("2026-10-06"),
    avgInvestedPct,
    pnlBySymbol: pnlSorted,
    buys,
    sells,
    rotations,
    trailExits,
    rebuys,
    filterOffs,
    filterOns,
    skipped,
    skippedTotal: Object.values(skipped).reduce((a, b) => a + b, 0),
    endCashPct: +((curve.at(-1)!.cash / endEq) * 100).toFixed(1),
    endHoldings: held.map((p) => ({ symbol: p.symbol, entryDate: p.entryDate, retPct: +((p.lastClose / p.entryFill - 1) * 100).toFixed(2) })),
    sellLog,
  };
}

const cfgs: Cfg[] = [];
for (const [base, type, rule] of [["A1", "A", 1], ["B2", "B", 2]] as const) {
  cfgs.push({ name: `${base}-base`, type, rule });
  for (const t of [15, 20, 25]) cfgs.push({ name: `${base}-trail${t}`, type, rule, trail: t / 100 });
}
const results = cfgs.map(run);
const etfBase = (sym: string) => {
  const ser = (etf.tr[sym] as { date: string; close: number }[]).filter((p) => p.date >= START && p.date <= END);
  const eq = ser.map((p) => (START_EQ * p.close) / ser[0].close);
  const hi = eq.indexOf(Math.max(...eq));
  return { name: sym, endValue: Math.round(eq.at(-1)!), returnPct: +((eq.at(-1)! / START_EQ - 1) * 100).toFixed(2), maxDDPct: maxDD(eq), high: Math.round(eq[hi]), highDate: ser[hi].date };
};
const ewBars: Record<string, SweepBar[]> = {};
for (const s of DURABLE) if (barMap[s]?.has(START)) ewBars[s] = barsBy[s];
const ew = equalWeightBuyAndHold({ bars: ewBars, totalReturnCloses: uni.tr }, calendar, START_EQ, 10_000);
const ewHi = ew.equityCurve.reduce((a, b) => (b.equity > a.equity ? b : a));
const ewSyms = Object.keys(ewBars);
const perStock = ewSyms.map((s) => {
  const tr = (uni.tr[s] as { date: string; close: number }[]).filter((p) => p.date >= START && p.date <= END);
  return [s, +((tr.at(-1)!.close / tr[0].close - 1) * 100).toFixed(1)];
}).sort((a, b) => (b[1] as number) - (a[1] as number));
const baselines = [
  { name: `Equal weight, ${ewSyms.length} durable earners`, endValue: Math.round(ew.finalEquity), returnPct: +ew.totalReturnPct.toFixed(2), maxDDPct: +ew.maxDrawdownPct.toFixed(2), high: Math.round(ewHi.equity), highDate: ewHi.date },
  etfBase("QQQ"),
  etfBase("SPY"),
];
const sig = { A: events.filter((e) => e.type === "A").length, B: events.filter((e) => e.type === "B").length };
const bySym: Record<string, string> = {};
for (const e of events) bySym[e.symbol] = (bySym[e.symbol] ?? "") + e.type;
const out = { universe: [...DURABLE].sort(), signals2026: sig, signalsBySymbol: bySym, results, baselines, perStock2026TotalReturnPct: perStock };
writeFileSync(DIR + "r3-results.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify({ sig, bySym, baselines, perStock }));
for (const r of results)
  console.log(
    r.name.padEnd(24), r.endValue, r.returnPct, "dd", r.maxDDPct, "hi", r.high, r.highDate, "nov20", r.valueNov20,
    "b/s", r.buys, r.sells, "rot", r.rotations, "trail", r.trailExits, "off/on", r.filterOffs, r.filterOns, "rebuy", r.rebuys,
    "skip", JSON.stringify(r.skipped), "cash%", r.endCashPct, "inv%", r.avgInvestedPct, "oct6", r.valueOct6, JSON.stringify(r.pnlBySymbol.slice(0, 4)), JSON.stringify(r.pnlBySymbol.slice(-2)), r.endHoldings.map((h) => `${h.symbol} ${h.retPct}`).join(", "),
  );

