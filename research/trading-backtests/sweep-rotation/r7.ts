// Research R7.2: walk-forward test of the rotation strategy on the point-in-time durable list.
// Grid (declared before running): trail {15,20,25}% x slots {4,5,6} x rotation {1 = swap only losers, 2 = always swap}
// x signal {A, B} = 36 settings. At each quarter start: run every setting on the prior 3 years (fresh $100k,
// that year's point-in-time list), pick best Sharpe (tie: lower max DD), trade the quarter with it.
// Continuous account; holdings carry; on a settings change the new trail applies to open positions; if slots
// shrink, the weakest holdings (lowest return since entry at the previous close) are sold at the quarter's first
// open. At a year boundary, holdings not on the new list are sold at the first open of the year.
// Reads data/universe.json, data/r4-etf-long.json, data/r6-etf-tr.json, data/events-ab-2021-2026.json,
// data/r7-pit-lists.json. Writes r7-results.json, equity-R7-2026.csv, equity-R7-2024-2026.csv, equity-R7-2024.csv, equity-R7-2025.csv.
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
const TODAY20: string[] = pit.today20;

const S: Record<string, { bars: SweepBar[]; idx: Map<string, number>; tr: Map<string, number> }> = {};
for (const s of uni.symbols as string[]) {
  if (!uni.universe[s].check.ok) continue;
  const bars: SweepBar[] = unpackBars(uni.universe[s].packed);
  S[s] = { bars, idx: new Map(bars.map((b, i) => [b.date, i])), tr: new Map((uni.tr[s] ?? []).map((x: any) => [x.date, x.close])) };
}
const CAL: string[] = (etfL.bars.SPY as SweepBar[]).map((b) => b.date).filter((d) => d <= "2026-12-04");
const lastBarBefore = (s: string, d: string) => { const b = S[s].bars; let lo = 0, hi = b.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (b[m].date < d) (a = m), (lo = m + 1); else hi = m - 1; } return a; };
const bar = (s: string, d: string) => { const i = S[s].idx.get(d); return i === undefined ? null : S[s].bars[i]; };
const lcb = (s: string, d: string) => S[s].bars[lastBarBefore(s, d)].close;
const closeOn = (s: string, d: string) => bar(s, d)?.close ?? lcb(s, d);
const openOn = (s: string, d: string) => bar(s, d)?.open ?? lcb(s, d);

interface Cfg { trail: number; slots: number; rule: 1 | 2; type: "A" | "B" }
const GRID: Cfg[] = [];
for (const type of ["A", "B"] as const) for (const rule of [1, 2] as const) for (const slots of [4, 5, 6]) for (const trail of [0.15, 0.2, 0.25]) GRID.push({ trail, slots, rule, type });
const FROZEN: Cfg = { trail: 0.2, slots: 5, rule: 1, type: "A" };
const cfgName = (c: Cfg) => `${c.type} ${c.rule === 1 ? "losers" : "always"} ${c.slots}sl ${c.trail * 100}%`;

// ---------------------------------------------------------------- stateful account
class Account {
  cash = START_EQ; eqPrev = START_EQ; pend = new Set<string>();
  held: { s: string; ed: string; fill: number; sh: number; maxC: number }[] = [];
  dates: string[] = []; eqs: number[] = []; buys = 0;
  private sell(p: Account["held"][0], d: string) { this.cash += p.sh * openOn(p.s, d) * (1 - SLIP); this.held.splice(this.held.indexOf(p), 1); }
  private weakest(d: string, excludeToday: boolean) {
    let w: Account["held"][0] | null = null, wr = Infinity;
    for (const p of this.held) { if (excludeToday && p.ed === d) continue; const r = lcb(p.s, d) / p.fill - 1; if (r < wr) (wr = r), (w = p); }
    return { w, wr };
  }
  day(d: string, cfg: Cfg, evs: Ev[], universe: Set<string>) {
    for (const p of [...this.held]) if (this.pend.has(p.s) || !universe.has(p.s)) this.sell(p, d);
    this.pend = new Set();
    while (this.held.length > cfg.slots) this.sell(this.weakest(d, false).w!, d);
    const rank = (a: Ev, b: Ev) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol);
    for (const ev of evs.sort(rank)) {
      if (!universe.has(ev.symbol) || this.held.some((p) => p.s === ev.symbol)) continue;
      if (this.held.length >= cfg.slots) {
        const { w, wr } = this.weakest(d, true);
        if (!w || (cfg.rule === 1 && !(wr < 0))) continue;
        this.sell(w, d);
      }
      const amt = Math.min(this.eqPrev / cfg.slots, this.cash);
      if (amt < 1) continue;
      const fill = openOn(ev.symbol, d) * (1 + SLIP);
      this.held.push({ s: ev.symbol, ed: d, fill, sh: amt / fill, maxC: -Infinity });
      this.cash -= amt; this.buys++;
    }
    let eq = this.cash;
    for (const p of this.held) { const c = closeOn(p.s, d); p.maxC = Math.max(p.maxC, c); eq += p.sh * c; if (c < (1 - cfg.trail) * p.maxC) this.pend.add(p.s); }
    this.dates.push(d); this.eqs.push(eq); this.eqPrev = eq;
  }
}
function stats(eqs: number[]) {
  let peak = -Infinity, dd = 0;
  for (const v of eqs) (peak = Math.max(peak, v)), (dd = Math.max(dd, (peak - v) / peak));
  const r = eqs.slice(1).map((v, i) => v / eqs[i] - 1);
  const mu = r.reduce((a, b) => a + b, 0) / r.length, sd = Math.sqrt(r.reduce((a, b) => a + (b - mu) ** 2, 0) / (r.length - 1));
  return { ret: (eqs.at(-1)! / START_EQ - 1) * 100, dd: dd * 100, sharpe: sd > 0 ? (mu / sd) * Math.sqrt(252) : 0 };
}
const byEntry = (evs: Ev[]) => { const m = new Map<string, Ev[]>(); for (const e of evs) m.set(e.entryDate, [...(m.get(e.entryDate) ?? []), e]); return m; };
const sessions = (a: string, b: string) => CAL.filter((d) => d >= a && d <= b);

// ---------------------------------------------------------------- quarters and choices
interface Q { label: string; year: string; start: string; end: string; cal: string[]; cfg: Cfg; top3: string[] }
const quarters: Q[] = [];
for (const y of ["2024", "2025", "2026"]) {
  const starts = ["01-01", "04-01", "07-01", "10-01"].map((m) => CAL.find((d) => d >= `${y}-${m}`)!);
  starts.forEach((st, i) => {
    const next = i < 3 ? starts[i + 1] : CAL.find((d) => d >= `${+y + 1}-01-01`) ?? "9999";
    const cal = CAL.filter((d) => d >= st && d < next);
    const univ = new Set(LIST[y]);
    const lbStart = `${+y - 3}${st.slice(4)}`, lbCal = CAL.filter((d) => d >= lbStart && d < st);
    const scored = GRID.map((c) => {
      const evs = EVENTS.filter((e) => e.type === c.type && univ.has(e.symbol) && e.signalDate >= lbCal[0] && e.entryDate <= lbCal.at(-1)!);
      const m = byEntry(evs), acc = new Account();
      for (const d of lbCal) acc.day(d, c, m.get(d) ?? [], univ);
      return { c, ...stats(acc.eqs) };
    }).sort((a, b) => b.sharpe - a.sharpe || a.dd - b.dd);
    quarters.push({ label: `${y} Q${i + 1}`, year: y, start: st, end: cal.at(-1)!, cal, cfg: scored[0].c, top3: scored.slice(0, 3).map((x) => `${cfgName(x.c)} (Sh ${x.sharpe.toFixed(2)}, DD ${x.dd.toFixed(0)}%)`) });
    console.log(`${y} Q${i + 1} ${st}: ${scored.slice(0, 3).map((x) => `${cfgName(x.c)} Sh ${x.sharpe.toFixed(2)} DD ${x.dd.toFixed(0)}`).join(" | ")}  [frozen rank ${scored.findIndex((x) => cfgName(x.c) === cfgName(FROZEN)) + 1}/36]`);
  });
}

// ---------------------------------------------------------------- runs over a test period
type Mode = { kind: "wf" } | { kind: "fixed"; cfg: Cfg; list: "pit" | "today" };
function runPeriod(a: string, b: string, mode: Mode, events: Ev[] = EVENTS, cfgOverride?: Map<string, Cfg>) {
  const acc = new Account();
  for (const q of quarters) {
    if (q.end < a || q.start > b) continue;
    const cfg = mode.kind === "wf" ? q.cfg : mode.cfg;
    const univ = new Set(mode.kind === "fixed" && mode.list === "today" ? TODAY20 : LIST[q.year]);
    const m = byEntry(events.filter((e) => e.type === cfg.type && e.entryDate >= q.start && e.entryDate <= q.end && e.signalDate >= a));
    for (const d of q.cal) if (d >= a && d <= b) acc.day(d, cfg, m.get(d) ?? [], univ);
  }
  return acc;
}
function bhPit(a: string, b: string) {
  const cal = sessions(a, b), eqs: number[] = [];
  let units = new Map<string, number>(), eq = START_EQ;
  const last = new Map<string, number>();
  cal.forEach((d, i) => {
    for (const s of Object.keys(S)) { const v = S[s].tr.get(d); if (v !== undefined) last.set(s, v); }
    if (i > 0) { eq = 0; for (const [s, u] of units) eq += u * last.get(s)!; }
    if (i === 0 || d.slice(0, 4) !== cal[i - 1].slice(0, 4)) {
      const live = LIST[d.slice(0, 4)].filter((s) => S[s]?.tr.has(d));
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
  const cal = sessions(a, b); let lv = m.get(cal[0])!; const p0 = lv;
  return cal.map((d) => ((lv = m.get(d) ?? lv), (START_EQ * lv) / p0));
};
function mulberry(x: number) { return () => { x |= 0; x = (x + 0x6d2b79f5) | 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function randomPct(a: string, b: string, wf: ReturnType<typeof stats>) {
  const ends: number[] = [], shs: number[] = [];
  for (let k = 1; k <= 500; k++) {
    const rng = mulberry(k * 7919 + a.length + +a.slice(0, 4));
    const evs: Ev[] = [];
    for (const q of quarters) {
      if (q.end < a || q.start > b) continue;
      const list = LIST[q.year];
      const n = EVENTS.filter((e) => e.type === q.cfg.type && list.includes(e.symbol) && e.entryDate >= q.start && e.entryDate <= q.end && e.signalDate >= a).length;
      let got = 0, guard = 0;
      while (got < n && guard++ < n * 500) {
        const d = q.cal[Math.floor(rng() * q.cal.length)], ci = CAL.indexOf(d), s = list[Math.floor(rng() * list.length)];
        if (!S[s] || !bar(s, d) || !bar(s, CAL[ci - 1])) continue;
        evs.push({ type: q.cfg.type, symbol: s, signalDate: CAL[ci - 1], entryDate: d, riskAtr: rng(), dispRvol: 0 });
        got++;
      }
    }
    const st = stats(runPeriod(a, b, { kind: "wf" }, evs).eqs);
    ends.push(st.ret); shs.push(st.sharpe);
  }
  ends.sort((x, y) => x - y); shs.sort((x, y) => x - y);
  return { retPctile: (ends.filter((x) => x < wf.ret).length / 500) * 100, sharpePctile: (shs.filter((x) => x < wf.sharpe).length / 500) * 100, randMedianRet: ends[250], randP10: ends[50], randP90: ends[450], randMedianSharpe: shs[250] };
}

const PERIODS: Record<string, [string, string]> = { "2026": ["2026-01-02", "2026-12-04"], "2024": ["2024-01-02", "2024-12-31"], "2025": ["2025-01-02", "2025-12-31"], "2024-2026": ["2024-01-02", "2026-12-04"] };
const out: any = { grid: GRID.map(cfgName), lists: LIST, quarters: quarters.map(({ cal, ...q }) => ({ ...q, cfg: cfgName(q.cfg) })), periods: {} };
for (const [p, [a, b]] of Object.entries(PERIODS)) {
  const wf = runPeriod(a, b, { kind: "wf" });
  const fpit = runPeriod(a, b, { kind: "fixed", cfg: FROZEN, list: "pit" });
  const f20 = runPeriod(a, b, { kind: "fixed", cfg: FROZEN, list: "today" });
  const bh = bhPit(a, b), qqq = etf("QQQ", a, b), spy = etf("SPY", a, b);
  const rows: Record<string, any> = { "Walk-forward": stats(wf.eqs), "Frozen R6 rules, PIT list": stats(fpit.eqs), "Frozen R6 rules, today's 20 (hindsight)": stats(f20.eqs),
    "Buy & hold PIT list": stats(bh), QQQ: stats(qqq), SPY: stats(spy) };
  const rnd = randomPct(a, b, rows["Walk-forward"]);
  out.periods[p] = { rows, random: rnd, wfBuys: wf.buys, wfEndHoldings: wf.held.map((h) => h.s) };
  console.log(`\n== ${p}`);
  for (const [k, v] of Object.entries(rows)) console.log(`| ${k} | ${v.ret.toFixed(1)}% | ${v.dd.toFixed(1)}% | ${v.sharpe.toFixed(2)} |`);
  console.log("random", JSON.stringify(Object.fromEntries(Object.entries(rnd).map(([k, v]) => [k, +v.toFixed(1)]))), "wf buys", wf.buys);
  const cal = sessions(a, b);
  if (wf.eqs.length !== cal.length) throw new Error("length mismatch " + p);
  writeFileSync(DIR + `equity-R7-${p}.csv`, ["date,walkforward,frozen,BHpit,QQQ,SPY,frozenPIT"].concat(cal.map((d, i) => [d, ...[wf.eqs[i], f20.eqs[i], bh[i], qqq[i], spy[i], fpit.eqs[i]].map((x) => x.toFixed(2))].join(","))).join("\n") + "\n");
}
writeFileSync(DIR + "r7-results.json", JSON.stringify(out, (k, v) => (typeof v === "number" ? +v.toFixed(4) : v), 1));
