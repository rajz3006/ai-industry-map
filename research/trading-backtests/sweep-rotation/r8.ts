// Research R8: forward test of fixes on the point-in-time (PIT) durable lists. Rules fixed up front, no re-tuning.
// F0 frozen rule (A, 5 slots of 20%, swap only losers, 20% trail), idle cash 0%.
// F1 F0 + idle cash in an equal-weight core of the PIT list (rebalanced at the first open of each month).
// F2 F0 + idle cash in QQQ.  F3 top-5 by 12-1 month return, monthly, keep if still top 7, 20% trail, stop cash waits.
// F4 F3 + list core.  W1/W3/W5 the R7 walk-forward with a 1/3/5-year training window.
// Core mechanics: a signal buy (total equity / 5) is paid from cash first, then by selling the core pro rata at
// the same open; money from any slot sale goes into the core at the NEXT open. Core trades pay 5 bps on turnover.
// Prices: slots and core trade split-adjusted opens/closes (no dividends); BH and the QQQ/SPY baselines are total return.
// Reads data/universe.json, data/r4-etf-long.json, data/r6-etf-tr.json, data/events-ab-2021-2026.json, data/r7-pit-lists.json.
import { readFileSync, writeFileSync } from "node:fs";
import { unpackBars } from "../../../src/lib/sweep/data.ts";
import type { SweepBar } from "../../../src/lib/sweep/types.ts";

const DIR = new URL("./", import.meta.url).pathname;
const START_EQ = 100_000, SLIP = 5 / 10_000;
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const etfL = JSON.parse(readFileSync(DIR + "data/r4-etf-long.json", "utf8"));
const etfTr = JSON.parse(readFileSync(DIR + "data/r6-etf-tr.json", "utf8"));
const pit = JSON.parse(readFileSync(DIR + "data/r7-pit-lists.json", "utf8"));
interface Ev { type: "A" | "B"; symbol: string; signalDate: string; entryDate: string; riskAtr: number; dispRvol: number }
const EVENTS: Ev[] = JSON.parse(readFileSync(DIR + "data/events-ab-2021-2026.json", "utf8"));
const LIST: Record<string, string[]> = { "2024": pit.years["2024"].durable, "2025": pit.years["2025"].durable, "2026": pit.years["2026"].durable };

const S: Record<string, { bars: SweepBar[]; idx: Map<string, number>; tr: Map<string, number> }> = {};
for (const s of uni.symbols as string[]) {
  if (!uni.universe[s].check.ok) continue;
  const bars: SweepBar[] = unpackBars(uni.universe[s].packed);
  S[s] = { bars, idx: new Map(bars.map((b, i) => [b.date, i])), tr: new Map((uni.tr[s] ?? []).map((x: any) => [x.date, x.close])) };
}
{ const bars: SweepBar[] = etfL.bars.QQQ; S.QQQ = { bars, idx: new Map(bars.map((b, i) => [b.date, i])), tr: new Map() }; }
const CAL: string[] = (etfL.bars.SPY as SweepBar[]).map((b) => b.date).filter((d) => d <= "2026-12-04");
const lbb = (s: string, d: string) => { const b = S[s].bars; let lo = 0, hi = b.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (b[m].date < d) (a = m), (lo = m + 1); else hi = m - 1; } return a; };
const bar = (s: string, d: string) => { const i = S[s].idx.get(d); return i === undefined ? null : S[s].bars[i]; };
const lcb = (s: string, d: string) => S[s].bars[lbb(s, d)].close;
const closeOn = (s: string, d: string) => bar(s, d)?.close ?? lcb(s, d);
const openOn = (s: string, d: string) => bar(s, d)?.open ?? lcb(s, d);
const listOf = (d: string) => LIST[d.slice(0, 4)];
const monthStart = (d: string) => { const i = CAL.indexOf(d); return i <= 0 || CAL[i - 1].slice(0, 7) !== d.slice(0, 7); };

interface Cfg { trail: number; slots: number; rule: 1 | 2; type: "A" | "B" }
const FROZEN: Cfg = { trail: 0.2, slots: 5, rule: 1, type: "A" };
type Core = "none" | "list" | "qqq";

class Acct {
  cash = START_EQ; eqPrev = START_EQ; newCash = 0;
  core = new Map<string, number>();
  held: { s: string; ed: string; fill: number; sh: number; maxC: number }[] = [];
  pend = new Set<string>(); stopped = new Set<string>();
  dates: string[] = []; eqs: number[] = []; inv: number[] = []; buys = 0;
  coreKind: Core;
  constructor(coreKind: Core) { this.coreKind = coreKind; }
  coreVal(d: string, at: "open" | "close") { let v = 0; for (const [s, sh] of this.core) v += sh * (at === "open" ? openOn(s, d) : closeOn(s, d)); return v; }
  sellPos(p: Acct["held"][0], d: string, stop = false) {
    const v = p.sh * openOn(p.s, d) * (1 - SLIP);
    this.cash += v; this.newCash += v; this.held.splice(this.held.indexOf(p), 1);
    if (stop) this.stopped.add(p.s);
  }
  /** Raise cash to `amt` by selling the core pro rata at the open. */
  fund(amt: number, d: string) {
    if (this.cash >= amt || !this.core.size) return;
    const cv = this.coreVal(d, "open"), need = amt - this.cash;
    const f = Math.min(1, need / (cv * (1 - SLIP)));
    for (const [s, sh] of this.core) { this.cash += sh * f * openOn(s, d) * (1 - SLIP); this.core.set(s, sh * (1 - f)); }
  }
  buy(sym: string, d: string, amt: number) {
    if (this.coreKind !== "none") this.fund(amt, d);
    amt = Math.min(amt, this.cash);
    if (amt < 1) return;
    const fill = openOn(sym, d) * (1 + SLIP);
    this.held.push({ s: sym, ed: d, fill, sh: amt / fill, maxC: -Infinity });
    this.cash -= amt; this.buys++;
  }
  /** Core step at the open: month start -> rebalance core + ready cash to equal weight; else add ready cash. */
  coreStep(d: string) {
    if (this.coreKind === "none") return;
    const ready = Math.max(0, this.cash - this.newCash);
    const names = this.coreKind === "qqq" ? ["QQQ"] : listOf(d).filter((s) => bar(s, d));
    if (monthStart(d) || [...this.core.keys()].some((s) => !names.includes(s))) {
      const cur = new Map([...this.core].map(([s, sh]) => [s, sh * openOn(s, d)]));
      const total = [...cur.values()].reduce((a, b) => a + b, 0) + ready;
      if (total < 1) return;
      const tgt = total / names.length;
      let turn = 0;
      for (const s of new Set([...names, ...cur.keys()])) turn += Math.abs((names.includes(s) ? tgt : 0) - (cur.get(s) ?? 0));
      const net = total - turn * SLIP, t2 = net / names.length;
      this.core = new Map(names.map((s) => [s, t2 / openOn(s, d)]));
      this.cash -= ready;
    } else if (ready >= 1) {
      const per = (ready * (1 - SLIP)) / names.length;
      for (const s of names) this.core.set(s, (this.core.get(s) ?? 0) + per / openOn(s, d));
      this.cash -= ready;
    }
  }
  close(d: string, trail: number) {
    let pos = 0;
    for (const p of this.held) { const c = closeOn(p.s, d); p.maxC = Math.max(p.maxC, c); pos += p.sh * c; if (c < (1 - trail) * p.maxC) this.pend.add(p.s); }
    const cv = this.coreVal(d, "close"), eq = this.cash + pos + cv;
    this.dates.push(d); this.eqs.push(eq); this.inv.push((pos + cv) / eq); this.eqPrev = eq; this.newCash = 0;
  }
  weakest(d: string, exToday: boolean) { let w: Acct["held"][0] | null = null, wr = Infinity; for (const p of this.held) { if (exToday && p.ed === d) continue; const r = lcb(p.s, d) / p.fill - 1; if (r < wr) (wr = r), (w = p); } return { w, wr }; }
  /** Sweep-signal day (F0/F1/F2/W). */
  signalDay(d: string, cfg: Cfg, evs: Ev[]) {
    const univ = new Set(listOf(d));
    for (const p of [...this.held]) if (this.pend.has(p.s) || !univ.has(p.s)) this.sellPos(p, d);
    this.pend = new Set();
    while (this.held.length > cfg.slots) this.sellPos(this.weakest(d, false).w!, d);
    const rank = (a: Ev, b: Ev) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol);
    for (const ev of evs.filter((e) => e.type === cfg.type).sort(rank)) {
      if (!univ.has(ev.symbol) || this.held.some((p) => p.s === ev.symbol)) continue;
      if (this.held.length >= cfg.slots) {
        const { w, wr } = this.weakest(d, true);
        if (!w || (cfg.rule === 1 && !(wr < 0))) continue;
        this.sellPos(w, d);
      }
      this.buy(ev.symbol, d, this.eqPrev / cfg.slots);
    }
    this.coreStep(d);
    this.close(d, cfg.trail);
  }
  /** Momentum day (F3/F4). */
  momDay(d: string) {
    const list = listOf(d), univ = new Set(list);
    for (const p of [...this.held]) if (this.pend.has(p.s) || !univ.has(p.s)) this.sellPos(p, d, this.pend.has(p.s));
    this.pend = new Set();
    if (monthStart(d)) {
      this.stopped = new Set();
      const ranked = list.map((s) => {
        const i = lbb(s, d);
        return { s, r: i >= 252 ? S[s].bars[i - 21].close / S[s].bars[i - 252].close - 1 : -Infinity };
      }).filter((x) => x.r > -Infinity).sort((a, b) => b.r - a.r).map((x) => x.s);
      const top5 = ranked.slice(0, 5), top7 = new Set(ranked.slice(0, 7));
      for (const p of [...this.held]) if (!top7.has(p.s)) this.sellPos(p, d);
      for (const s of top5) { if (this.held.length >= 5) break; if (!this.held.some((p) => p.s === s)) this.buy(s, d, this.eqPrev / 5); }
    }
    this.coreStep(d);
    this.close(d, 0.2);
  }
}
function stats(a: Acct | number[]) {
  const eqs = Array.isArray(a) ? a : a.eqs;
  let peak = -Infinity, dd = 0;
  for (const v of eqs) (peak = Math.max(peak, v)), (dd = Math.max(dd, (peak - v) / peak));
  const r = eqs.slice(1).map((v, i) => v / eqs[i] - 1);
  const mu = r.reduce((x, y) => x + y, 0) / r.length, sd = Math.sqrt(r.reduce((x, y) => x + (y - mu) ** 2, 0) / (r.length - 1));
  return { ret: (eqs.at(-1)! / START_EQ - 1) * 100, dd: dd * 100, sharpe: (mu / sd) * Math.sqrt(252),
    invested: Array.isArray(a) ? 100 : (a.inv.reduce((x, y) => x + y, 0) / a.inv.length) * 100, trades: Array.isArray(a) ? 0 : a.buys };
}
const byEntry = (evs: Ev[]) => { const m = new Map<string, Ev[]>(); for (const e of evs) m.set(e.entryDate, [...(m.get(e.entryDate) ?? []), e]); return m; };
const EVM = byEntry(EVENTS);

// ---------------------------------------------------------------- walk-forward choices (R7 code, window = 1/3/5 years)
const GRID: Cfg[] = [];
for (const type of ["A", "B"] as const) for (const rule of [1, 2] as const) for (const slots of [4, 5, 6]) for (const trail of [0.15, 0.2, 0.25]) GRID.push({ trail, slots, rule, type });
const cfgName = (c: Cfg) => `${c.type} ${c.rule === 1 ? "losers" : "always"} ${c.slots}sl ${c.trail * 100}%`;
const QSTARTS: string[] = [];
for (const y of ["2024", "2025", "2026"]) for (const m of ["01-01", "04-01", "07-01", "10-01"]) QSTARTS.push(CAL.find((d) => d >= `${y}-${m}`)!);
const EV_START = "2021-01-04"; // events file starts 2021-01-01 (signals from the first session)
function choose(qs: string, years: number) {
  const y = qs.slice(0, 4), univ = new Set(LIST[y]);
  const lbStart = [`${+y - years}${qs.slice(4)}`, EV_START].sort().at(-1)!;
  const lbCal = CAL.filter((d) => d >= lbStart && d < qs);
  const scored = GRID.map((c) => {
    const evs = EVENTS.filter((e) => e.type === c.type && univ.has(e.symbol) && e.signalDate >= lbCal[0] && e.entryDate <= lbCal.at(-1)!);
    const m = byEntry(evs), acc = new Acct("none");
    for (const d of lbCal) {
      // fixed universe in the training window (that year's PIT list), as in R7
      const u = new Set(LIST[y]);
      for (const p of [...acc.held]) if (acc.pend.has(p.s)) acc.sellPos(p, d);
      acc.pend = new Set();
      const rank = (a: Ev, b: Ev) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol);
      for (const ev of (m.get(d) ?? []).sort(rank)) {
        if (!u.has(ev.symbol) || acc.held.some((p) => p.s === ev.symbol)) continue;
        if (acc.held.length >= c.slots) { const { w, wr } = acc.weakest(d, true); if (!w || (c.rule === 1 && !(wr < 0))) continue; acc.sellPos(w, d); }
        acc.buy(ev.symbol, d, acc.eqPrev / c.slots);
      }
      acc.close(d, c.trail);
    }
    return { c, ...stats(acc), lbStart };
  }).sort((a, b) => b.sharpe - a.sharpe || a.dd - b.dd);
  return { cfg: scored[0].c, lbStart };
}
const CHOICES: Record<number, { qs: string; cfg: Cfg; lbStart: string }[]> = {};
for (const w of [1, 3, 5]) CHOICES[w] = QSTARTS.map((qs) => ({ qs, ...choose(qs, w) }));
const cfgAt = (w: number, d: string) => [...CHOICES[w]].reverse().find((q) => d >= q.qs)!.cfg;

// ---------------------------------------------------------------- runs
type RunName = "F0" | "F1" | "F2" | "F3" | "F4" | "W1" | "W3" | "W5";
function runPeriod(name: RunName, a: string, b: string) {
  const core: Core = name === "F1" || name === "F4" ? "list" : name === "F2" ? "qqq" : "none";
  const acc = new Acct(core);
  for (const d of CAL) {
    if (d < a || d > b) continue;
    if (name === "F3" || name === "F4") acc.momDay(d);
    else {
      const cfg = name.startsWith("W") ? cfgAt(+name.slice(1), d) : FROZEN;
      acc.signalDay(d, cfg, (EVM.get(d) ?? []).filter((e) => e.signalDate >= a));
    }
  }
  return acc;
}
function bhPit(a: string, b: string) {
  const cal = CAL.filter((d) => d >= a && d <= b), eqs: number[] = [];
  let units = new Map<string, number>(), eq = START_EQ;
  const last = new Map<string, number>();
  cal.forEach((d, i) => {
    for (const s of Object.keys(S)) { const v = S[s].tr.get(d); if (v !== undefined) last.set(s, v); }
    if (i > 0) { eq = 0; for (const [s, u] of units) eq += u * last.get(s)!; }
    if (i === 0 || d.slice(0, 4) !== cal[i - 1].slice(0, 4)) {
      const live = listOf(d).filter((s) => S[s]?.tr.has(d));
      const tgt = eq / live.length;
      let turn = 0;
      for (const s of live) turn += Math.abs(tgt - (units.get(s) ?? 0) * (last.get(s) ?? 0));
      for (const [s, u] of units) if (!live.includes(s)) turn += u * last.get(s)!;
      eq -= turn * SLIP;
      units = new Map(live.map((s) => [s, eq / live.length / last.get(s)!]));
    }
    eqs.push(eq);
  });
  return eqs;
}
const etf = (sym: string, a: string, b: string) => {
  const m = new Map<string, number>((etfTr[sym] as any[]).map((x) => [x.date, x.close]));
  const cal = CAL.filter((d) => d >= a && d <= b); let lv = m.get(cal[0])!; const p0 = lv;
  return cal.map((d) => ((lv = m.get(d) ?? lv), (START_EQ * lv) / p0));
};

const PERIODS: Record<string, [string, string]> = { "2024": ["2024-01-02", "2024-12-31"], "2025": ["2025-01-02", "2025-12-31"], "2026": ["2026-01-02", "2026-12-04"], "2024-2026": ["2024-01-02", "2026-12-04"] };
const RUNS: RunName[] = ["F0", "F1", "F2", "F3", "F4", "W1", "W3", "W5"];
const out: any = { choices: Object.fromEntries(Object.entries(CHOICES).map(([w, qs]) => [w, qs.map((q) => ({ quarter: q.qs, cfg: cfgName(q.cfg), trainFrom: q.lbStart }))])), periods: {}, months2026: {} };
const f = (x: number, d = 1) => (x >= 0 ? "+" : "") + x.toFixed(d);
const accs: Record<string, Record<string, Acct>> = {};
for (const [p, [a, b]] of Object.entries(PERIODS)) {
  accs[p] = {};
  const rows: Record<string, any> = {};
  for (const r of RUNS) { accs[p][r] = runPeriod(r, a, b); rows[r] = stats(accs[p][r]); }
  const bh = bhPit(a, b), q = etf("QQQ", a, b), s = etf("SPY", a, b);
  rows["BH PIT"] = stats(bh); rows.QQQ = stats(q); rows.SPY = stats(s);
  out.periods[p] = rows;
  console.log(`\n== ${p}`);
  for (const [k, v] of Object.entries(rows)) console.log(`| ${k} | ${f(v.ret)}% | ${v.dd.toFixed(1)}% | ${v.sharpe.toFixed(2)} | ${v.invested.toFixed(0)}% | ${v.trades || "–"} |`);
  if (p === "2024-2026") {
    const cal = CAL.filter((d) => d >= a && d <= b);
    writeFileSync(DIR + "equity-R8-2024-2026.csv", ["date,F0,F1,F2,F3,F4,BH,QQQ"].concat(cal.map((d, i) => [d, ...["F0", "F1", "F2", "F3", "F4"].map((r) => accs[p][r].eqs[i].toFixed(2)), bh[i].toFixed(2), q[i].toFixed(2)].join(","))).join("\n") + "\n");
  }
  if (p === "2026") {
    const cal = CAL.filter((d) => d >= a && d <= b);
    const series: Record<string, number[]> = { F0: accs[p].F0.eqs, F1: accs[p].F1.eqs, F2: accs[p].F2.eqs, F3: accs[p].F3.eqs, F4: accs[p].F4.eqs, BH: bh, QQQ: q };
    const months = [...new Set(cal.map((d) => d.slice(0, 7)))];
    console.log("\n2026 by month: | Month | " + Object.keys(series).join(" | ") + " |");
    let prevI = -1;
    for (const m of months) {
      const last = cal.map((d, i) => (d.startsWith(m) ? i : -1)).filter((i) => i >= 0).at(-1)!;
      const row = Object.fromEntries(Object.entries(series).map(([k, e]) => [k, (e[last] / (prevI < 0 ? START_EQ : e[prevI]) - 1) * 100]));
      out.months2026[m] = row;
      console.log(`| ${m} | ${Object.values(row).map((v) => f(v) + "%").join(" | ")} |`);
      prevI = last;
    }
  }
}
for (const w of [1, 3, 5]) console.log(`W${w}:`, CHOICES[w].map((q) => `${q.qs.slice(0, 7)} ${cfgName(q.cfg)}`).join(" | "), "| train from", CHOICES[w][0].lbStart);
writeFileSync(DIR + "r8-results.json", JSON.stringify(out, (k, v) => (typeof v === "number" ? +v.toFixed(4) : v), 1));

// Holdings carried into 2026 by the continuous F0 account (why the continuous 2026 differs from a fresh 2026 start).
{
  const acc = runPeriod("F0", "2024-01-02", "2025-12-31");
  const carry = acc.held.map((p) => {
    return { s: p.s, entry: p.ed, inList2026: LIST["2026"].includes(p.s), weight: (p.sh * closeOn(p.s, "2025-12-31")) / acc.eqs.at(-1)! * 100, ret2026: (closeOn(p.s, "2026-12-04") / closeOn(p.s, "2025-12-31") - 1) * 100 };
  });
  out.carryInto2026 = carry;
  console.log("F0 carried into 2026:", carry.map((c) => `${c.s} (bought ${c.entry}, ${c.weight.toFixed(0)}% of account, in 2026 list: ${c.inList2026}, stock 2026 to Dec 4 ${f(c.ret2026, 0)}%)`).join("; "));
  writeFileSync(DIR + "r8-results.json", JSON.stringify(out, (k, v) => (typeof v === "number" ? +v.toFixed(4) : v), 1));
}
