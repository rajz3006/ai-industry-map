// Research R4: robustness of improvements to "A1 + 20% trailing stop" (research only).
// Reads data/universe.json, data/r4-etf-long.json (QQQ/SPY 2016-2026), data/events-2021-2026.json (r4-events.ts).
// Writes r4-results.json, equity-R4-*.csv. Idea list and pass rule are fixed below BEFORE running.
//
// Day order (same as r2.ts): (1) exits decided at the previous close fill at today's open,
// (2) new signals with entry today (rank, free slot -> buy, full -> rule-1 rotation),
// (3) intraday hard stop (only idea E4), (4) mark at the close and decide tomorrow's exits.
import { readFileSync, writeFileSync } from "node:fs";
import { unpackBars } from "../../../src/lib/sweep/data.ts";
import type { SweepBar } from "../../../src/lib/sweep/types.ts";

const DIR = new URL("./", import.meta.url).pathname;
const START_EQ = 100_000;
const SLIP = 5 / 10_000;
const DURABLE = "MSFT META AAPL NVDA AVGO AMD ARM QCOM CDNS CSCO AMAT LRCX ANET MPWR TER TEL TT CMI EME PWR".split(" ");

// ------------------------------------------------------------------ data
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const etfL = JSON.parse(readFileSync(DIR + "data/r4-etf-long.json", "utf8"));
const etf26 = JSON.parse(readFileSync(DIR + "data/etf.json", "utf8"));
interface Ev { symbol: string; signalDate: string; entryDate: string; riskAtr: number; dispRvol: number; sweepExtreme: number; atr: number }
const allEvents: Ev[] = JSON.parse(readFileSync(DIR + "data/events-2021-2026.json", "utf8"));

interface SymData { bars: SweepBar[]; idx: Map<string, number>; pre: Float64Array; atr: Float64Array }
const S: Record<string, SymData> = {};
for (const s of uni.symbols as string[]) {
  if (!uni.universe[s].check.ok) continue;
  const bars: SweepBar[] = unpackBars(uni.universe[s].packed);
  const pre = new Float64Array(bars.length + 1);
  const atr = new Float64Array(bars.length).fill(NaN);
  const tr: number[] = [];
  bars.forEach((b, i) => {
    pre[i + 1] = pre[i] + b.close;
    const pc = i ? bars[i - 1].close : b.close;
    tr.push(Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc)));
    if (i >= 14) { let t = 0; for (let j = i - 13; j <= i; j++) t += tr[j]; atr[i] = t / 14; }
  });
  S[s] = { bars, idx: new Map(bars.map((b, i) => [b.date, i])), pre, atr };
}
const ALL_SYMS = Object.keys(S).sort();
const qqq: SweepBar[] = etfL.bars.QQQ;
const qIdx = new Map(qqq.map((b, i) => [b.date, i]));
const CAL: string[] = (etfL.bars.SPY as SweepBar[]).map((b) => b.date);
const calIdx = new Map(CAL.map((d, i) => [d, i]));
{ // the 2026 calendar must be the one r2.ts used
  const a = (etf26.bars.SPY as SweepBar[]).map((b) => b.date).filter((d) => d >= "2026-01-02").join();
  const b = CAL.filter((d) => d >= "2026-01-02").join();
  if (a !== b) throw new Error("calendar mismatch");
}
const lastBarBefore = (s: string, d: string): number => { // index of last bar with date < d
  const bars = S[s].bars; let lo = 0, hi = bars.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (bars[m].date < d) (ans = m), (lo = m + 1); else hi = m - 1; }
  return ans;
};
const lastCloseBefore = (s: string, d: string) => S[s].bars[lastBarBefore(s, d)].close;
const bar = (s: string, d: string) => { const i = S[s].idx.get(d); return i === undefined ? null : S[s].bars[i]; };
const closeOn = (s: string, d: string) => bar(s, d)?.close ?? lastCloseBefore(s, d);
const openOn = (s: string, d: string) => bar(s, d)?.open ?? lastCloseBefore(s, d);
const sma = (s: string, d: string, n: number) => { const i = S[s].idx.get(d)!; if (i + 1 < n) return NaN; return (S[s].pre[i + 1] - S[s].pre[i + 1 - n]) / n; };
const atrAt = (s: string, d: string) => { const i = S[s].idx.get(d); return i === undefined ? NaN : S[s].atr[i]; };
const rs = (s: string, d: string, n: number) => {
  const i = S[s].idx.get(d)!, qi = qIdx.get(d)!;
  if (i < n || qi < n) return -Infinity;
  return S[s].bars[i].close / S[s].bars[i - n].close - qqq[qi].close / qqq[qi - n].close;
};
const medAtrCache = new Map<string, number>();
const medAtrPct = (syms: string[], d: string) => {
  const k = syms.length + d;
  if (!medAtrCache.has(k)) {
    const v = syms.map((s) => atrAt(s, d) / (bar(s, d)?.close ?? NaN)).filter((x) => x > 0).sort((a, b) => a - b);
    medAtrCache.set(k, v[v.length >> 1]);
  }
  return medAtrCache.get(k)!;
};

// ------------------------------------------------------------------ config
interface Cfg {
  slots: number;
  trail: { kind: "pct"; p: number; ref: "close" | "high" } | { kind: "atr"; k: number };
  tighten?: { gain: number; p: number };
  hardDays?: number;
  trend?: number;
  rankBy: "risk" | "rs" | "rvol"; rsLen?: number;
  weak: "ret" | "rel";
  minHold: number;
  rotX: number;
  cooldown: number;
  sizing: "equal" | "vol"; volCap?: number;
}
const BASE: Cfg = { slots: 5, trail: { kind: "pct", p: 0.2, ref: "close" }, rankBy: "risk", weak: "ret", minHold: 0, rotX: 0, cooldown: 0, sizing: "equal" };

interface Pos { symbol: string; entryDate: string; entryI: number; entryFill: number; shares: number; maxClose: number; maxHigh: number; lastClose: number; hardStop: number; qOpen: number }

function run(cfg: Cfg, events: Ev[], syms: string[], start: string, end: string, wantCurve = false) {
  const cal = CAL.filter((d) => d >= start && d <= end);
  const evs = events.filter((e) => e.signalDate >= cal[0] && e.entryDate <= end);
  const byEntry = new Map<string, Ev[]>();
  for (const e of evs) byEntry.set(e.entryDate, [...(byEntry.get(e.entryDate) ?? []), e]);
  const slot = 1 / cfg.slots;
  let cash = START_EQ, equityPrev = START_EQ;
  const held: Pos[] = [];
  let pending = new Set<string>();
  const stoppedAt = new Map<string, number>();
  let buys = 0, rotations = 0, stops = 0;
  const curve: { date: string; equity: number; cash: number; holdings: string }[] = [];
  const sell = (p: Pos, px: number) => { cash += p.shares * px * (1 - SLIP); held.splice(held.indexOf(p), 1); };
  const baseRank = (a: Ev, b: Ev) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol);
  const rank = cfg.rankBy === "risk" ? baseRank
    : cfg.rankBy === "rvol" ? (a: Ev, b: Ev) => b.dispRvol - a.dispRvol || baseRank(a, b)
    : (a: Ev, b: Ev) => rs(b.symbol, b.signalDate, cfg.rsLen!) - rs(a.symbol, a.signalDate, cfg.rsLen!) || baseRank(a, b);
  for (const d of cal) {
    const di = calIdx.get(d)!;
    // 1. exits at the open
    for (const p of [...held]) if (pending.has(p.symbol)) { sell(p, openOn(p.symbol, d)); stops++; stoppedAt.set(p.symbol, di); }
    pending = new Set();
    // 2. new signals
    for (const ev of (byEntry.get(d) ?? []).sort(rank)) {
      if (held.some((p) => p.symbol === ev.symbol)) continue;
      if (cfg.cooldown && stoppedAt.has(ev.symbol) && di - stoppedAt.get(ev.symbol)! < cfg.cooldown) continue;
      if (cfg.trend) { const m = sma(ev.symbol, ev.signalDate, cfg.trend); if (!(S[ev.symbol].bars[S[ev.symbol].idx.get(ev.signalDate)!].close > m)) continue; }
      if (held.length >= cfg.slots) {
        const cands = held.filter((p) => p.entryDate !== d && di - p.entryI >= cfg.minHold);
        if (!cands.length) continue;
        let weakest = cands[0], wr = Infinity;
        for (const p of cands) {
          let r = lastCloseBefore(p.symbol, d) / p.entryFill - 1;
          if (cfg.weak === "rel") r -= qqq[qIdx.get(d)! - 1].close / p.qOpen - 1;
          if (r < wr) (wr = r), (weakest = p);
        }
        if (!(wr < -cfg.rotX)) continue;
        sell(weakest, openOn(weakest.symbol, d));
        rotations++;
      }
      let amount = slot * equityPrev;
      if (cfg.sizing === "vol") {
        const ap = atrAt(ev.symbol, ev.signalDate) / S[ev.symbol].bars[S[ev.symbol].idx.get(ev.signalDate)!].close;
        const m = medAtrPct(syms, ev.signalDate);
        if (ap > 0 && m > 0) amount *= Math.min(cfg.volCap!, Math.max(1 / cfg.volCap!, m / ap));
      }
      amount = Math.min(amount, cash);
      if (amount < 1) continue;
      const fill = openOn(ev.symbol, d) * (1 + SLIP);
      held.push({ symbol: ev.symbol, entryDate: d, entryI: di, entryFill: fill, shares: amount / fill, maxClose: -Infinity, maxHigh: -Infinity, lastClose: fill,
        hardStop: ev.sweepExtreme - 0.1 * ev.atr, qOpen: qqq[qIdx.get(d)!].open });
      cash -= amount;
      buys++;
    }
    // 3. intraday hard stop below the sweep extreme, first N sessions (entry day = session 0)
    if (cfg.hardDays) for (const p of [...held]) {
      if (di - p.entryI >= cfg.hardDays) continue;
      const b = bar(p.symbol, d);
      if (b && b.low <= p.hardStop) { sell(p, Math.min(p.entryDate === d ? Infinity : b.open, p.hardStop)); stops++; stoppedAt.set(p.symbol, di); }
    }
    // 4. mark; decide tomorrow's exits
    let eq = cash;
    for (const p of held) {
      const b = bar(p.symbol, d);
      p.lastClose = closeOn(p.symbol, d);
      p.maxClose = Math.max(p.maxClose, p.lastClose);
      p.maxHigh = Math.max(p.maxHigh, b?.high ?? p.lastClose);
      eq += p.shares * p.lastClose;
      const t = cfg.trail;
      if (t.kind === "pct") {
        let pct = t.p;
        if (cfg.tighten && p.maxClose / p.entryFill - 1 >= cfg.tighten.gain) pct = cfg.tighten.p;
        const ref = t.ref === "high" ? p.maxHigh : p.maxClose;
        if (p.lastClose < (1 - pct) * ref) pending.add(p.symbol);
      } else {
        const a = atrAt(p.symbol, d);
        if (a > 0 && p.lastClose < p.maxClose - t.k * a) pending.add(p.symbol);
      }
    }
    curve.push({ date: d, equity: eq, cash, holdings: held.map((p) => p.symbol).join("|") });
    equityPrev = eq;
  }
  const eqs = curve.map((c) => c.equity);
  let peak = -Infinity, dd = 0;
  for (const v of eqs) (peak = Math.max(peak, v)), (dd = Math.max(dd, (peak - v) / peak));
  const rets = eqs.slice(1).map((v, i) => v / eqs[i] - 1);
  const mu = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mu) ** 2, 0) / (rets.length - 1));
  const ret = eqs.at(-1)! / START_EQ - 1;
  return { end: eqs.at(-1)!, ret: ret * 100, dd: dd * 100, rdd: ret / Math.max(dd, 0.01), sharpe: sd > 0 ? (mu / sd) * Math.sqrt(252) : 0, buys, rotations, stops, nEv: evs.length, curve: wantCurve ? curve : undefined };
}

// ------------------------------------------------------------------ slices, universes
const SLICES: Record<string, [string, string]> = {
  "2026": ["2026-01-02", "2026-12-04"], H1: ["2026-01-02", "2026-06-30"], H2: ["2026-07-01", "2026-12-04"],
  "2021": ["2021-01-01", "2021-12-31"], "2022": ["2022-01-01", "2022-12-31"], "2023": ["2023-01-01", "2023-12-31"],
  "2024": ["2024-01-01", "2024-12-31"], "2025": ["2025-01-01", "2025-12-31"],
};
const OOS = ["H1", "H2", "2021", "2022", "2023", "2024", "2025"];
const UNIS: Record<string, string[]> = { all: ALL_SYMS, durable: DURABLE };

// ------------------------------------------------------------------ idea list (fixed before running)
// Each idea: main setting + neighbours. Earnings idea skipped (no historical earnings dates; see report).
type Idea = { id: string; name: string; main: [string, Partial<Cfg>]; nb: [string, Partial<Cfg>][] };
const pct = (p: number, ref: "close" | "high" = "close") => ({ trail: { kind: "pct" as const, p, ref } });
const IDEAS: Idea[] = [
  { id: "E1", name: "ATR chandelier trail (max close − k·ATR14)", main: ["k=3", { trail: { kind: "atr", k: 3 } }], nb: [["k=2.5", { trail: { kind: "atr", k: 2.5 } }], ["k=4", { trail: { kind: "atr", k: 4 } }]] },
  { id: "E2", name: "Trail from highest HIGH", main: ["20% of high", pct(0.2, "high")], nb: [["15% of high", pct(0.15, "high")], ["25% of high", pct(0.25, "high")]] },
  { id: "E3", name: "Tighten trail after a big gain", main: ["12% once +40%", { tighten: { gain: 0.4, p: 0.12 } }],
    nb: [["12% once +30%", { tighten: { gain: 0.3, p: 0.12 } }], ["12% once +50%", { tighten: { gain: 0.5, p: 0.12 } }], ["10% once +40%", { tighten: { gain: 0.4, p: 0.1 } }], ["15% once +40%", { tighten: { gain: 0.4, p: 0.15 } }]] },
  { id: "E4", name: "Hard stop below sweep extreme for first N sessions", main: ["N=10", { hardDays: 10 }], nb: [["N=5", { hardDays: 5 }], ["N=20", { hardDays: 20 }]] },
  { id: "I1", name: "Stock trend filter: signal close > SMA(n)", main: ["SMA200", { trend: 200 }], nb: [["SMA100", { trend: 100 }], ["SMA150", { trend: 150 }], ["SMA250", { trend: 250 }]] },
  { id: "I2", name: "Rank same-day signals by RS vs QQQ", main: ["63d", { rankBy: "rs", rsLen: 63 }], nb: [["42d", { rankBy: "rs", rsLen: 42 }], ["126d", { rankBy: "rs", rsLen: 126 }]] },
  { id: "I3", name: "Rank same-day signals by displacement RVOL", main: ["rvol", { rankBy: "rvol" }], nb: [] },
  { id: "R1", name: "Weakest = lowest return relative to QQQ since entry", main: ["rel QQQ", { weak: "rel" }], nb: [] },
  { id: "R2", name: "Minimum holding sessions before rotation", main: ["5", { minHold: 5 }], nb: [["3", { minHold: 3 }], ["10", { minHold: 10 }], ["15", { minHold: 15 }]] },
  { id: "R3", name: "Rotate only if weakest below entry by > X", main: ["X=5%", { rotX: 0.05 }], nb: [["X=2%", { rotX: 0.02 }], ["X=8%", { rotX: 0.08 }]] },
  { id: "RE", name: "Cooldown after a stop (baseline already allows buy-back)", main: ["10", { cooldown: 10 }], nb: [["5", { cooldown: 5 }], ["20", { cooldown: 20 }]] },
  { id: "S1", name: "Number of slots", main: ["6", { slots: 6 }], nb: [["4", { slots: 4 }], ["8", { slots: 8 }]] },
  { id: "S2", name: "Volatility-scaled sizing (median ATR%/ATR%, capped)", main: ["cap 2x", { sizing: "vol", volCap: 2 }], nb: [["cap 1.5x", { sizing: "vol", volCap: 1.5 }], ["cap 3x", { sizing: "vol", volCap: 3 }]] },
];

// ------------------------------------------------------------------ evaluate
type Row = Record<string, Record<string, ReturnType<typeof run>>>; // uni -> slice -> result
const evalCfg = (cfg: Cfg): Row => {
  const out: Row = {};
  for (const [u, syms] of Object.entries(UNIS)) {
    const set = new Set(syms), evs = allEvents.filter((e) => set.has(e.symbol));
    out[u] = {};
    for (const [sl, [a, b]] of Object.entries(SLICES)) out[u][sl] = run(cfg, evs, syms, a, b);
  }
  return out;
};
const base = evalCfg(BASE);
const b26 = base.all["2026"];
console.log("BASELINE 2026 U-all", b26.end.toFixed(0), b26.ret.toFixed(2), "dd", b26.dd.toFixed(2));
if (Math.round(b26.end) !== 148711) throw new Error("baseline not reproduced");

const score = (r: Row, u: string, k: "sharpe" | "rdd") => {
  let w = 0, l = 0;
  for (const sl of OOS) { const x = r[u][sl][k] - base[u][sl][k]; if (x > 0.01) w++; else if (x < -0.01) l++; }
  return { w, l, net: w - l };
};
const passRule = (r: Row) => {
  const sA = score(r, "all", "sharpe"), dA = score(r, "all", "rdd"), sD = score(r, "durable", "sharpe");
  const halves = ["H1", "H2"].every((h) => r.all[h].sharpe >= base.all[h].sharpe - 0.1);
  return { sA, dA, sD, halves, core: sA.net >= 3 && dA.net >= 3 && halves && sD.net >= 1 };
};
const fmtRow = (label: string, r: Row, u: string) => {
  const x = r[u];
  return `| ${label} | ${x["2026"].ret.toFixed(1)}% | ${x["2026"].dd.toFixed(1)}% | ${x["2026"].rdd.toFixed(2)} | ${x["2026"].sharpe.toFixed(2)} | ` +
    ["H1", "H2", "2021", "2022", "2023", "2024", "2025"].map((s) => `${x[s].ret.toFixed(0)} / ${x[s].sharpe.toFixed(2)}`).join(" | ");
};
const results: any[] = [{ id: "BASE", label: "baseline", cfg: BASE, r: base }];
const md: string[] = [];
const header = "| Setting | 2026 ret | 2026 DD | ret/DD | Sharpe | H1 | H2 | 2021 | 2022 | 2023 | 2024 | 2025 | Sharpe W-L (7) | ret/DD W-L (7) | Pass |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|";
const passed: Idea[] = [];
for (const idea of IDEAS) {
  const rows: { label: string; r: Row; isMain: boolean }[] = [];
  for (const [label, p] of [idea.main, ...idea.nb]) rows.push({ label, r: evalCfg({ ...BASE, ...p } as Cfg), isMain: label === idea.main[0] });
  const main = rows[0];
  const pm = passRule(main.r);
  const nbOk = rows.slice(1).filter((x) => score(x.r, "all", "sharpe").net >= 1).length;
  const nbPass = rows.length === 1 || nbOk * 2 >= rows.length - 1;
  const pass = pm.core && nbPass;
  if (pass) passed.push(idea);
  const why = pass ? "PASS" : `FAIL (${[!(pm.sA.net >= 3) && "Sharpe", !(pm.dA.net >= 3) && "ret/DD", !pm.halves && "H1/H2", !(pm.sD.net >= 1) && "durable", !nbPass && "neighbours"].filter(Boolean).join(", ")})`;
  md.push(`\n### ${idea.id}: ${idea.name} — ${why}\n`);
  for (const u of ["all", "durable"]) {
    md.push(`\nU-${u} (cells H1..2025 = return % / Sharpe)\n\n${header}`);
    md.push(fmtRow("baseline", base, u) + " | | | |");
    for (const x of rows) {
      const s = score(x.r, u, "sharpe"), d = score(x.r, u, "rdd");
      md.push(fmtRow((x.isMain ? "**" + x.label + "**" : x.label), x.r, u) + ` | ${s.w}-${s.l} | ${d.w}-${d.l} | ${x.isMain && u === "all" ? (pass ? "PASS" : "fail") : ""} |`);
    }
  }
  for (const x of rows) results.push({ id: idea.id, label: x.label, main: x.isMain, r: x.r, score: { sharpeAll: score(x.r, "all", "sharpe"), rddAll: score(x.r, "all", "rdd"), sharpeDur: score(x.r, "durable", "sharpe") } });
  const s = score(main.r, "all", "sharpe"), d = score(main.r, "all", "rdd"), sd = score(main.r, "durable", "sharpe");
  console.log(idea.id.padEnd(3), idea.main[0].padEnd(14), "2026", main.r.all["2026"].ret.toFixed(1).padStart(6), "dd", main.r.all["2026"].dd.toFixed(1),
    "| Sh W-L", `${s.w}-${s.l}`, "rdd", `${d.w}-${d.l}`, "dur", `${sd.w}-${sd.l}`, "halves", pm.halves, "nb", `${nbOk}/${rows.length - 1}`, why);
}

// ------------------------------------------------------------------ combination (at most one) and final candidate
let finalCfg: Cfg = BASE, finalLabel = "baseline (no change)";
if (passed.length >= 2) {
  const c = { ...BASE } as Cfg;
  for (const i of passed) Object.assign(c, i.main[1]);
  const r = evalCfg(c);
  const pc = passRule(r);
  md.push(`\n### Combination: ${passed.map((i) => i.id + " " + i.main[0]).join(" + ")} — ${pc.core ? "PASS" : "FAIL"}\n`);
  for (const u of ["all", "durable"]) { md.push(`\nU-${u}\n\n${header}`); md.push(fmtRow("baseline", base, u) + " | | | |"); const s = score(r, u, "sharpe"), d = score(r, u, "rdd"); md.push(fmtRow("combo", r, u) + ` | ${s.w}-${s.l} | ${d.w}-${d.l} | |`); }
  results.push({ id: "COMBO", label: passed.map((i) => i.id).join("+"), r, pass: pc });
  console.log("COMBO", passed.map((i) => i.id).join("+"), "2026", r.all["2026"].ret.toFixed(1), "pass", pc.core);
  if (pc.core) (finalCfg = c), (finalLabel = "combo " + passed.map((i) => i.id + " " + i.main[0]).join(" + "));
  else { finalCfg = { ...BASE, ...passed[0].main[1] } as Cfg; finalLabel = passed[0].id + " " + passed[0].main[0]; }
} else if (passed.length === 1) { finalCfg = { ...BASE, ...passed[0].main[1] } as Cfg; finalLabel = passed[0].id + " " + passed[0].main[0]; }
console.log("FINAL", finalLabel);

// ------------------------------------------------------------------ random-signal test
function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function randomEvents(rng: () => number, syms: string[], start: string, end: string, n: number): Ev[] {
  const cal = CAL.filter((d) => d >= start && d <= end);
  const out: Ev[] = [];
  let guard = 0;
  while (out.length < n && guard++ < n * 200) {
    const i = 1 + Math.floor(rng() * (cal.length - 1));
    const sd = cal[i - 1], ed = cal[i], s = syms[Math.floor(rng() * syms.length)];
    const b = bar(s, sd), si = S[s].idx.get(sd);
    if (!b || !bar(s, ed) || si === undefined || si < 260 || !(S[s].atr[si] > 0)) continue;
    out.push({ symbol: s, signalDate: sd, entryDate: ed, riskAtr: rng(), dispRvol: 0, sweepExtreme: b.low, atr: S[s].atr[si] });
  }
  return out;
}
const RAND_N = 500;
const randomTest = (cfg: Cfg) => {
  const out: Record<string, Record<string, any>> = {};
  for (const [u, syms] of Object.entries(UNIS)) {
    out[u] = {};
    const set = new Set(syms), evs = allEvents.filter((e) => set.has(e.symbol));
    for (const [sl, [a, b]] of Object.entries(SLICES)) {
      if (sl === "H1" || sl === "H2") continue;
      const actual = run(cfg, evs, syms, a, b);
      const rs: number[] = [], ss: number[] = [];
      for (let seed = 1; seed <= RAND_N; seed++) {
        const r = run(cfg, randomEvents(mulberry(seed * 7919 + sl.length), syms, a, b, actual.nEv), syms, a, b);
        rs.push(r.ret), ss.push(r.sharpe);
      }
      rs.sort((x, y) => x - y); ss.sort((x, y) => x - y);
      const pctile = (arr: number[], v: number) => +((arr.filter((x) => x < v).length / arr.length) * 100).toFixed(1);
      out[u][sl] = { n: actual.nEv, ret: +actual.ret.toFixed(2), sharpe: +actual.sharpe.toFixed(2), retPctile: pctile(rs, actual.ret), sharpePctile: pctile(ss, actual.sharpe),
        randMedianRet: +rs[RAND_N >> 1].toFixed(1), randP10: +rs[Math.floor(RAND_N * 0.1)].toFixed(1), randP90: +rs[Math.floor(RAND_N * 0.9)].toFixed(1) };
    }
  }
  return out;
};
const randBase = randomTest(BASE);
const randFinal = finalCfg === BASE ? randBase : randomTest(finalCfg);
for (const [nm, rt] of [["baseline", randBase], ["final", randFinal]] as const)
  for (const u of Object.keys(rt)) console.log("RANDOM", nm, u, Object.entries(rt[u]).map(([sl, v]: any) => `${sl}: ret ${v.ret} p${v.retPctile} (rand med ${v.randMedianRet}, p10 ${v.randP10}, p90 ${v.randP90}) Sh p${v.sharpePctile}`).join(" | "));

// ------------------------------------------------------------------ outputs
const writeCurve = (name: string, cfg: Cfg, u: string) => {
  const set = new Set(UNIS[u]);
  const r = run(cfg, allEvents.filter((e) => set.has(e.symbol)), UNIS[u], ...SLICES["2026"], true);
  writeFileSync(DIR + `equity-R4-${name}-${u}.csv`, ["date,equity,cash,holdings"].concat(r.curve!.map((c) => `${c.date},${c.equity.toFixed(2)},${c.cash.toFixed(2)},${c.holdings}`)).join("\n") + "\n");
};
for (const u of ["all", "durable"]) { writeCurve("baseline", BASE, u); if (finalCfg !== BASE) writeCurve("final", finalCfg, u); }
const slim = (x: any) => JSON.parse(JSON.stringify(x, (k, v) => (k === "curve" ? undefined : typeof v === "number" ? +v.toFixed(4) : v)));
writeFileSync(DIR + "r4-results.json", JSON.stringify(slim({ baseline: BASE, passed: passed.map((i) => i.id), final: { label: finalLabel, cfg: finalCfg }, results, random: { baseline: randBase, final: randFinal } }), null, 1));
writeFileSync(DIR + "r4-tables.md", md.join("\n") + "\n");
