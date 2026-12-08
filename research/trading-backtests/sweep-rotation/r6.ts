// Research R6: A1 + 20% trailing stop on the 20 Durable earners as ONE continuous account,
// $100k on 2021-01-04 -> 2026-12-04, compounding, positions carry across year ends. Research only.
// Rules = r2.ts/r4.ts baseline (5 slots of 20% of the previous close's equity, rule-1 rotation, rank by risk in ATR,
// 20% trail from highest close -> sell next open, 5 bps per side). Reads data/events-ab-2021-2026.json (type A).
// QQQ/SPY total-return closes are fetched once into data/r6-etf-tr.json (Alpaca, adjustment=all).
// Writes r6-results.json, equity-R6-main.csv, equity-R6-<run>.csv.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { unpackBars, createAlpacaProvider } from "../../../src/lib/sweep/data.ts";
import type { SweepBar } from "../../../src/lib/sweep/types.ts";

const DIR = new URL("./", import.meta.url).pathname;
const START = "2021-01-04", END = "2026-12-04";
const START_EQ = 100_000, SLIP = 5 / 10_000;
const SYMS = "MSFT META AAPL NVDA AVGO AMD ARM QCOM CDNS CSCO AMAT LRCX ANET MPWR TER TEL TT CMI EME PWR".split(" ");
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const etfL = JSON.parse(readFileSync(DIR + "data/r4-etf-long.json", "utf8"));
if (!existsSync(DIR + "data/r6-etf-tr.json")) {
  const prov = createAlpacaProvider({ now: () => new Date("2026-12-05T17:00:00Z") });
  writeFileSync(DIR + "data/r6-etf-tr.json", JSON.stringify(await prov.getTotalReturnCloses(["QQQ", "SPY"], "2020-12-01", END)));
}
const etfTr = JSON.parse(readFileSync(DIR + "data/r6-etf-tr.json", "utf8"));
interface Ev { type: string; symbol: string; signalDate: string; entryDate: string; riskAtr: number; dispRvol: number }
const EV: Ev[] = JSON.parse(readFileSync(DIR + "data/events-ab-2021-2026.json", "utf8")).filter((e: Ev) => e.type === "A" && SYMS.includes(e.symbol) && e.signalDate >= START && e.entryDate <= END);

const S: Record<string, { bars: SweepBar[]; idx: Map<string, number>; tr: Map<string, number>; atr: Float64Array }> = {};
for (const s of SYMS) {
  const bars: SweepBar[] = unpackBars(uni.universe[s].packed);
  const atr = new Float64Array(bars.length).fill(NaN);
  const tr = bars.map((b, i) => { const pc = i ? bars[i - 1].close : b.close; return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc)); });
  for (let i = 14; i < bars.length; i++) { let t = 0; for (let j = i - 13; j <= i; j++) t += tr[j]; atr[i] = t / 14; }
  S[s] = { bars, idx: new Map(bars.map((b, i) => [b.date, i])), tr: new Map((uni.tr[s] ?? []).map((x: any) => [x.date, x.close])), atr };
}
const CAL: string[] = (etfL.bars.SPY as SweepBar[]).map((b) => b.date).filter((d) => d >= START && d <= END);
const lastBarBefore = (s: string, d: string) => { const b = S[s].bars; let lo = 0, hi = b.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (b[m].date < d) (a = m), (lo = m + 1); else hi = m - 1; } return a; };
const bar = (s: string, d: string) => { const i = S[s].idx.get(d); return i === undefined ? null : S[s].bars[i]; };
const lcb = (s: string, d: string) => S[s].bars[lastBarBefore(s, d)].close;
const closeOn = (s: string, d: string) => bar(s, d)?.close ?? lcb(s, d);
const openOn = (s: string, d: string) => bar(s, d)?.open ?? lcb(s, d);
const atrPct = (s: string, d: string) => { const i = S[s].idx.get(d); return i === undefined ? NaN : S[s].atr[i] / S[s].bars[i].close; };
const medAtr = (d: string) => { const v = SYMS.map((s) => atrPct(s, d)).filter((x) => x > 0).sort((a, b) => a - b); return v[v.length >> 1]; };

function stats(dates: string[], eqs: number[]) {
  let peak = -Infinity, pd = "", dd = 0, ddPeak = "", ddTrough = "";
  eqs.forEach((v, i) => { if (v > peak) (peak = v), (pd = dates[i]); const x = (peak - v) / peak; if (x > dd) (dd = x), (ddPeak = pd), (ddTrough = dates[i]); });
  const r = eqs.slice(1).map((v, i) => v / eqs[i] - 1);
  const mu = r.reduce((a, b) => a + b, 0) / r.length, sd = Math.sqrt(r.reduce((a, b) => a + (b - mu) ** 2, 0) / (r.length - 1));
  const end = eqs.at(-1)!, yrs = (Date.parse(dates.at(-1)!) - Date.parse(dates[0])) / (365.25 * 864e5);
  const yearly: Record<string, number> = {};
  let prev = eqs[0];
  dates.forEach((d, i) => { if (i === dates.length - 1 || dates[i + 1].slice(0, 4) !== d.slice(0, 4)) { yearly[d.slice(0, 4)] = (eqs[i] / prev - 1) * 100; prev = eqs[i]; } });
  return { end, ret: (end / eqs[0] - 1) * 100, cagr: ((end / eqs[0]) ** (1 / yrs) - 1) * 100, dd: dd * 100, ddPeak, ddTrough, sharpe: (mu / sd) * Math.sqrt(252), yearly };
}

interface Cfg { trail: number; vol?: boolean }
function run(cfg: Cfg, evs: Ev[]) {
  const byEntry = new Map<string, Ev[]>();
  for (const e of evs) byEntry.set(e.entryDate, [...(byEntry.get(e.entryDate) ?? []), e]);
  let cash = START_EQ, eqPrev = START_EQ;
  type P = { s: string; ed: string; fill: number; sh: number; cost: number; maxC: number; last: number };
  const held: P[] = [];
  const closed: { s: string; ed: string; xd: string; pnl: number; ret: number; why: string }[] = [];
  let pend = new Set<string>();
  const eqs: number[] = [], inv: number[] = [];
  const rank = (a: Ev, b: Ev) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol);
  const sell = (p: P, d: string, why: string) => {
    const px = openOn(p.s, d) * (1 - SLIP);
    cash += p.sh * px; held.splice(held.indexOf(p), 1);
    closed.push({ s: p.s, ed: p.ed, xd: d, pnl: p.sh * px - p.cost, ret: (px / p.fill - 1) * 100, why });
  };
  for (const d of CAL) {
    for (const p of [...held]) if (pend.has(p.s)) sell(p, d, "trail");
    pend = new Set();
    for (const ev of (byEntry.get(d) ?? []).sort(rank)) {
      if (held.some((p) => p.s === ev.symbol)) continue;
      if (held.length >= 5) {
        const c = held.filter((p) => p.ed !== d);
        if (!c.length) continue;
        let w = c[0], wr = Infinity;
        for (const p of c) { const r = lcb(p.s, d) / p.fill - 1; if (r < wr) (wr = r), (w = p); }
        if (!(wr < 0)) continue;
        sell(w, d, "rotation");
      }
      let amt = 0.2 * eqPrev;
      if (cfg.vol) { const a = atrPct(ev.symbol, ev.signalDate), m = medAtr(ev.signalDate); if (a > 0 && m > 0) amt *= Math.min(2, Math.max(0.5, m / a)); }
      amt = Math.min(amt, cash);
      if (amt < 1) continue;
      const fill = openOn(ev.symbol, d) * (1 + SLIP);
      held.push({ s: ev.symbol, ed: d, fill, sh: amt / fill, cost: amt, maxC: -Infinity, last: fill });
      cash -= amt;
    }
    let eq = cash;
    for (const p of held) { p.last = closeOn(p.s, d); p.maxC = Math.max(p.maxC, p.last); eq += p.sh * p.last; if (p.last < (1 - cfg.trail) * p.maxC) pend.add(p.s); }
    eqs.push(eq); inv.push(1 - cash / eq); eqPrev = eq;
  }
  const wins = closed.filter((c) => c.ret > 0), losses = closed.filter((c) => c.ret <= 0);
  const pnlBy: Record<string, number> = {};
  for (const c of closed) pnlBy[c.s] = (pnlBy[c.s] ?? 0) + c.pnl;
  for (const p of held) pnlBy[p.s] = (pnlBy[p.s] ?? 0) + p.sh * p.last - p.cost;
  return { ...stats(CAL, eqs), eqs, invested: (inv.reduce((a, b) => a + b, 0) / inv.length) * 100, buys: closed.length + held.length, closedN: closed.length,
    winRate: (wins.length / closed.length) * 100, avgWin: wins.reduce((a, c) => a + c.ret, 0) / wins.length, avgLoss: losses.reduce((a, c) => a + c.ret, 0) / losses.length,
    trailExits: closed.filter((c) => c.why === "trail").length, rotations: closed.filter((c) => c.why === "rotation").length,
    pnlBy, closed, held: held.map((p) => ({ symbol: p.s, entryDate: p.ed, entryFill: p.fill, lastClose: p.last, gainPct: (p.last / p.fill - 1) * 100, trailSellBelow: 0.8 * p.maxC, highestClose: p.maxC, value: p.sh * p.last })) };
}

// ---------------------------------------------------------------- baselines
function bh(rebalanceYearly: boolean) {
  const eqs: number[] = [];
  let w: Map<string, number> = new Map(); // shares in TR units
  let base: Map<string, number> = new Map();
  let eq = START_EQ;
  const last = new Map<string, number>();
  CAL.forEach((d, i) => {
    for (const s of SYMS) { const v = S[s].tr.get(d); if (v !== undefined) last.set(s, v); }
    const newYear = i === 0 || (rebalanceYearly && d.slice(0, 4) !== CAL[i - 1].slice(0, 4));
    if (i > 0) { eq = 0; for (const [s, u] of w) eq += u * last.get(s)!; }
    if (newYear) {
      const live = SYMS.filter((s) => S[s].tr.has(d));
      const target = eq / live.length;
      let turnover = 0;
      for (const s of live) turnover += Math.abs(target - (w.get(s) ?? 0) * (last.get(s) ?? 0));
      for (const [s, u] of w) if (!live.includes(s)) turnover += u * last.get(s)!;
      const net = eq - turnover * SLIP;
      w = new Map(live.map((s) => [s, net / live.length / last.get(s)!]));
      eq = net;
    }
    eqs.push(eq);
  });
  return eqs;
}
const etfCurve = (sym: string) => {
  const m = new Map<string, number>((etfTr[sym] as any[]).map((x) => [x.date, x.close]));
  const p0 = m.get(CAL[0])!;
  let lastV = p0;
  return CAL.map((d, i) => { lastV = m.get(d) ?? lastV; return (START_EQ * lastV) / p0; }); // no costs on the ETF baselines
};

const main = run({ trail: 0.2 }, EV);
const runs: Record<string, ReturnType<typeof run>> = { "A1 + trail 20%": main, "A1 + trail 15%": run({ trail: 0.15 }, EV), "A1 + trail 25%": run({ trail: 0.25 }, EV), "A1 + trail 20% + vol sizing": run({ trail: 0.2, vol: true }, EV) };
const bhCurve = bh(false), bhReb = bh(true), qqq = etfCurve("QQQ"), spy = etfCurve("SPY");
const bases: Record<string, ReturnType<typeof stats>> = { "Buy & hold the 20 (no rebalance)": stats(CAL, bhCurve), "Buy & hold the 20 (rebalanced yearly)": stats(CAL, bhReb), "QQQ": stats(CAL, qqq), "SPY": stats(CAL, spy) };

// contributors + "without top 1 / top 3" (re-simulated with those stocks' signals removed)
const contrib = Object.entries(main.pnlBy).sort((a, b) => b[1] - a[1]);
const top = contrib.map((c) => c[0]);
const without1 = run({ trail: 0.2 }, EV.filter((e) => e.symbol !== top[0]));
const without3 = run({ trail: 0.2 }, EV.filter((e) => !top.slice(0, 3).includes(e.symbol)));

// random entries
function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rEnd: number[] = [], rSh: number[] = [];
for (let k = 1; k <= 500; k++) {
  const rng = mulberry(k * 7919 + 6);
  const evs: Ev[] = [];
  while (evs.length < EV.length) {
    const i = 1 + Math.floor(rng() * (CAL.length - 1)), s = SYMS[Math.floor(rng() * SYMS.length)];
    if (bar(s, CAL[i - 1]) && bar(s, CAL[i])) evs.push({ type: "A", symbol: s, signalDate: CAL[i - 1], entryDate: CAL[i], riskAtr: rng(), dispRvol: 0 });
  }
  const r = run({ trail: 0.2 }, evs);
  rEnd.push(r.end); rSh.push(r.sharpe);
}
rEnd.sort((a, b) => a - b); rSh.sort((a, b) => a - b);
const random = { n: EV.length, endPctile: (rEnd.filter((x) => x < main.end).length / 5), sharpePctile: (rSh.filter((x) => x < main.sharpe).length / 5),
  medianEnd: rEnd[250], p10End: rEnd[50], p90End: rEnd[450], medianSharpe: rSh[250] };

// ---------------------------------------------------------------- outputs
writeFileSync(DIR + "equity-R6-main.csv", ["date,A1trail20,BH20,QQQ,SPY"].concat(CAL.map((d, i) => [d, main.eqs[i], bhCurve[i], qqq[i], spy[i]].map((x, j) => (j ? (x as number).toFixed(2) : x)).join(","))).join("\n") + "\n");
for (const [k, r] of Object.entries(runs)) if (k !== "A1 + trail 20%") writeFileSync(DIR + `equity-R6-${k.replace(/[^a-z0-9]+/gi, "-").replace(/-$/, "")}.csv`, ["date,equity"].concat(CAL.map((d, i) => `${d},${r.eqs[i].toFixed(2)}`)).join("\n") + "\n");
const slim = (r: any) => { const { eqs, closed, ...rest } = r; return rest; };
writeFileSync(DIR + "r6-results.json", JSON.stringify({ period: [START, END], signals: EV.length, runs: Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, slim(r)])), baselines: bases,
  contributors: contrib, without: { top1: { removed: top[0], ...slim(without1) }, top3: { removed: top.slice(0, 3), ...slim(without3) } }, closedTrades: main.closed, random },
  (k, v) => (typeof v === "number" ? +v.toFixed(4) : v), 1));

const f = (x: number, d = 1) => x.toFixed(d);
console.log("signals", EV.length);
for (const [k, r] of Object.entries(runs)) console.log(`| ${k} | $${Math.round(r.end).toLocaleString("en-US")} | ${f(r.ret)}% | ${f(r.cagr)}% | ${f(r.dd)}% (${r.ddPeak} → ${r.ddTrough}) | ${f(r.sharpe, 2)} | ${f(r.invested, 0)}% | ${r.buys} (${r.trailExits} trail, ${r.rotations} rot) | ${f(r.winRate, 0)}% | +${f(r.avgWin)}% / ${f(r.avgLoss)}% |`);
for (const [k, r] of Object.entries(bases)) console.log(`| ${k} | $${Math.round(r.end).toLocaleString("en-US")} | ${f(r.ret)}% | ${f(r.cagr)}% | ${f(r.dd)}% (${r.ddPeak} → ${r.ddTrough}) | ${f(r.sharpe, 2)} | 100% | – | – | – |`);
console.log("YEARLY", ["A1 + trail 20%", "A1 + trail 15%", "A1 + trail 25%", "A1 + trail 20% + vol sizing"].map((k) => k + ": " + JSON.stringify(Object.fromEntries(Object.entries(runs[k].yearly).map(([y, v]) => [y, +v.toFixed(1)])))).join("\n"));
for (const [k, r] of Object.entries(bases)) console.log("YEARLY", k, JSON.stringify(Object.fromEntries(Object.entries(r.yearly).map(([y, v]) => [y, +v.toFixed(1)]))));
console.log("CONTRIB", contrib.map(([s, v]) => `${s} ${Math.round(v)}`).join(", "));
console.log("WITHOUT top1", top[0], Math.round(without1.end), f(without1.cagr), f(without1.dd), f(without1.sharpe, 2), "| top3", top.slice(0, 3).join(" "), Math.round(without3.end), f(without3.cagr), f(without3.dd), f(without3.sharpe, 2));
console.log("HELD", main.held.map((h) => `${h.symbol} ${h.entryDate} @${f(h.entryFill, 2)} last ${f(h.lastClose, 2)} ${f(h.gainPct)}% trailSellBelow ${f(h.trailSellBelow, 2)} val ${Math.round(h.value)}`).join("\n"));
console.log("RANDOM", JSON.stringify(random));
const pnlSum = Object.values(main.pnlBy).reduce((a, b) => a + b, 0);
console.log("pnl check", Math.round(pnlSum), Math.round(main.end - START_EQ));
