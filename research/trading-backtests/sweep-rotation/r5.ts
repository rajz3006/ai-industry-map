// Research R5: results by cash-flow tier, 2021–2026 (fresh $100k each year). Research only.
// Reads data/universe.json, data/r4-etf-long.json, data/events-ab-2021-2026.json (r5-events.ts),
// reports/earners-vs-borrowers-v2-2026-11-19.json. Writes r5-results.json and r5-tables.md.
//
// S0 equal-weight buy and hold (total-return closes, first-session close to last close, 5 bps in and out).
// S1 no signal: 1/N per stock at the first-session close (split-adjusted bars, like S2/S3); 20% trail from the
//    highest close since (re)entry -> sell next open; back in at the next open after a close above the previous
//    N closes (N = 20; neighbour 50), with that stock's own slot cash.
// S2 A1 + 20% trail; S3 B2 + 20% trail (r2.ts / r4.ts rules, within the group).
// S4 S2 rules on random entries (same count, random dates/stocks of the group), 200 seeds.
import { readFileSync, writeFileSync } from "node:fs";
import { unpackBars } from "../../../src/lib/sweep/data.ts";
import type { SweepBar } from "../../../src/lib/sweep/types.ts";

const DIR = new URL("./", import.meta.url).pathname;
const START_EQ = 100_000;
const SLIP = 5 / 10_000;
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const etfL = JSON.parse(readFileSync(DIR + "data/r4-etf-long.json", "utf8"));
const tiers: any[] = Object.values(JSON.parse(readFileSync(DIR + "../../../reports/earners-vs-borrowers-v2-2026-11-19.json", "utf8")));
interface Ev { type: "A" | "B"; symbol: string; signalDate: string; entryDate: string; riskAtr: number; dispRvol: number }
const EVENTS: Ev[] = JSON.parse(readFileSync(DIR + "data/events-ab-2021-2026.json", "utf8"));

const S: Record<string, { bars: SweepBar[]; idx: Map<string, number>; tr: Map<string, number> }> = {};
for (const s of uni.symbols as string[]) {
  if (!uni.universe[s].check.ok) continue;
  const bars: SweepBar[] = unpackBars(uni.universe[s].packed);
  S[s] = { bars, idx: new Map(bars.map((b, i) => [b.date, i])), tr: new Map((uni.tr[s] ?? []).map((x: any) => [x.date, x.close])) };
}
const CAL: string[] = (etfL.bars.SPY as SweepBar[]).map((b) => b.date);
const lastBarBefore = (s: string, d: string) => {
  const bars = S[s].bars; let lo = 0, hi = bars.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (bars[m].date < d) (ans = m), (lo = m + 1); else hi = m - 1; }
  return ans;
};
const bar = (s: string, d: string) => { const i = S[s].idx.get(d); return i === undefined ? null : S[s].bars[i]; };
const lastCloseBefore = (s: string, d: string) => S[s].bars[lastBarBefore(s, d)].close;
const closeOn = (s: string, d: string) => bar(s, d)?.close ?? lastCloseBefore(s, d);
const openOn = (s: string, d: string) => bar(s, d)?.open ?? lastCloseBefore(s, d);

function stats(eqs: number[]) {
  let peak = -Infinity, dd = 0;
  for (const v of eqs) (peak = Math.max(peak, v)), (dd = Math.max(dd, (peak - v) / peak));
  const rets = eqs.slice(1).map((v, i) => v / eqs[i] - 1);
  const mu = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mu) ** 2, 0) / (rets.length - 1));
  return { ret: (eqs.at(-1)! / START_EQ - 1) * 100, dd: dd * 100, sharpe: sd > 0 ? (mu / sd) * Math.sqrt(252) : 0 };
}

// ---------------------------------------------------------------- S0
function s0(syms: string[], cal: string[]) {
  const d0 = cal[0];
  const live = syms.filter((s) => S[s].tr.has(d0) && bar(s, d0));
  if (!live.length) return null;
  const w = (START_EQ * (1 - SLIP)) / live.length;
  const last = new Map(live.map((s) => [s, S[s].tr.get(d0)!]));
  const eqs = cal.map((d, k) => {
    let eq = 0;
    for (const s of live) { const v = S[s].tr.get(d); if (v !== undefined) last.set(s, v); eq += (w * last.get(s)!) / S[s].tr.get(d0)!; }
    return k === cal.length - 1 ? eq * (1 - SLIP) : eq;
  });
  return stats([START_EQ, ...eqs.slice(1)]);
}

// ---------------------------------------------------------------- S1
function s1(syms: string[], cal: string[], hiN: number) {
  const d0 = cal[0];
  const live = syms.filter((s) => bar(s, d0));
  if (!live.length) return null;
  const slot = START_EQ / live.length;
  const st = live.map((s) => ({ s, cash: 0, sh: slot * (1 - SLIP) / bar(s, d0)!.close, maxC: bar(s, d0)!.close, sellNext: false, buyNext: false }));
  const eqs: number[] = [START_EQ];
  for (const d of cal.slice(1)) {
    let eq = 0;
    for (const p of st) {
      if (p.sellNext) { p.cash += p.sh * openOn(p.s, d) * (1 - SLIP); p.sh = 0; p.sellNext = false; }
      if (p.buyNext) { const px = openOn(p.s, d) * (1 + SLIP); p.sh = p.cash / px; p.cash = 0; p.maxC = -Infinity; p.buyNext = false; }
      const c = closeOn(p.s, d);
      if (p.sh > 0) { p.maxC = Math.max(p.maxC, c); if (c < 0.8 * p.maxC) p.sellNext = true; }
      else {
        const i = S[p.s].idx.get(d);
        if (i !== undefined && i >= hiN) { let m = -Infinity; for (let j = i - hiN; j < i; j++) m = Math.max(m, S[p.s].bars[j].close); if (c > m) p.buyNext = true; }
      }
      eq += p.cash + p.sh * c;
    }
    eqs.push(eq);
  }
  return stats(eqs);
}

// ---------------------------------------------------------------- S2/S3 rotation (r2 rules + 20% trail)
function rot(evsAll: Ev[], cal: string[], rule: 1 | 2) {
  const end = cal.at(-1)!;
  const byEntry = new Map<string, Ev[]>();
  for (const e of evsAll) if (e.signalDate >= cal[0] && e.entryDate <= end) byEntry.set(e.entryDate, [...(byEntry.get(e.entryDate) ?? []), e]);
  let cash = START_EQ, eqPrev = START_EQ;
  const held: { s: string; ed: string; fill: number; sh: number; maxC: number }[] = [];
  let pend = new Set<string>();
  const eqs: number[] = [];
  const rank = (a: Ev, b: Ev) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol);
  const sell = (p: (typeof held)[0], d: string) => { cash += p.sh * openOn(p.s, d) * (1 - SLIP); held.splice(held.indexOf(p), 1); };
  let n = 0;
  for (const d of cal) {
    for (const p of [...held]) if (pend.has(p.s)) sell(p, d);
    pend = new Set();
    for (const ev of (byEntry.get(d) ?? []).sort(rank)) {
      n++;
      if (held.some((p) => p.s === ev.symbol)) continue;
      if (held.length >= 5) {
        const c = held.filter((p) => p.ed !== d);
        if (!c.length) continue;
        let w = c[0], wr = Infinity;
        for (const p of c) { const r = lastCloseBefore(p.s, d) / p.fill - 1; if (r < wr) (wr = r), (w = p); }
        if (rule === 1 && !(wr < 0)) continue;
        sell(w, d);
      }
      const amt = Math.min(0.2 * eqPrev, cash);
      if (amt < 1) continue;
      const fill = openOn(ev.symbol, d) * (1 + SLIP);
      held.push({ s: ev.symbol, ed: d, fill, sh: amt / fill, maxC: -Infinity });
      cash -= amt;
    }
    let eq = cash;
    for (const p of held) { const c = closeOn(p.s, d); p.maxC = Math.max(p.maxC, c); eq += p.sh * c; if (c < 0.8 * p.maxC) pend.add(p.s); }
    eqs.push(eq);
    eqPrev = eq;
  }
  return { ...stats(eqs), n };
}
function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function randEvents(rng: () => number, syms: string[], cal: string[], n: number): Ev[] {
  const out: Ev[] = [];
  let g = 0;
  while (out.length < n && g++ < n * 500) {
    const i = 1 + Math.floor(rng() * (cal.length - 1)), s = syms[Math.floor(rng() * syms.length)];
    if (!bar(s, cal[i - 1]) || !bar(s, cal[i])) continue;
    out.push({ type: "A", symbol: s, signalDate: cal[i - 1], entryDate: cal[i], riskAtr: rng(), dispRvol: 0 });
  }
  return out;
}

// ---------------------------------------------------------------- run
const YEARS: Record<string, [string, string]> = { "2021": ["2021-01-01", "2021-12-31"], "2022": ["2022-01-01", "2022-12-31"], "2023": ["2023-01-01", "2023-12-31"], "2024": ["2024-01-01", "2024-12-31"], "2025": ["2025-01-01", "2025-12-31"], "2026": ["2026-01-02", "2026-12-04"] };
const groups: Record<string, string[]> = {};
for (const r of tiers) if (S[r.sym]) (groups[r.tier] ??= []).push(r.sym);
const dropped = tiers.filter((r) => !S[r.sym]).map((r) => r.sym);
const ORDER = ["Durable earner", "Earner, leveraged", "Earner, peak-cycle risk", "Stretched (capex eats the cash)", "Borrower, debt-funded", "Borrower, pre-profit", "Special (FCF screen does not apply)", "Not screened"];
const STRATS = ["S0 buy & hold", "S1 trail+20d re-entry", "S1n trail+50d re-entry", "S2 A1+trail20", "S3 B2+trail20", "S4 random (median)"];
const RAND = 200;
const out: any = { dropped, groups, results: {} };
const md: string[] = [];
const fmt = (x: number | null | undefined, d = 1) => (x === null || x === undefined || Number.isNaN(x) ? "–" : x.toFixed(d));
const summary: string[] = [];
for (const g of ORDER) {
  const syms = groups[g];
  const res: Record<string, Record<string, any>> = Object.fromEntries(STRATS.map((s) => [s, {}]));
  const counts: Record<string, string> = {};
  const pctiles: number[] = [];
  for (const [y, [a, b]] of Object.entries(YEARS)) {
    const cal = CAL.filter((d) => d >= a && d <= b);
    const evs = EVENTS.filter((e) => syms.includes(e.symbol));
    const A = evs.filter((e) => e.type === "A"), B = evs.filter((e) => e.type === "B");
    counts[y] = `${A.filter((e) => e.signalDate >= cal[0] && e.entryDate <= b).length}/${B.filter((e) => e.signalDate >= cal[0] && e.entryDate <= b).length}`;
    res[STRATS[0]][y] = s0(syms, cal);
    res[STRATS[1]][y] = s1(syms, cal, 20);
    res[STRATS[2]][y] = s1(syms, cal, 50);
    const r2 = rot(A, cal, 1);
    res[STRATS[3]][y] = r2;
    res[STRATS[4]][y] = rot(B, cal, 2);
    const live = syms.filter((s) => S[s].bars[0].date <= b);
    const rr: { ret: number; dd: number; sharpe: number }[] = [];
    for (let k = 1; k <= RAND; k++) rr.push(rot(randEvents(mulberry(k * 7919 + Number(y)), live, cal, r2.n), cal, 1));
    const sorted = rr.map((x) => x.ret).sort((p, q) => p - q);
    const pct = r2.n ? (sorted.filter((x) => x < r2.ret).length / RAND) * 100 : NaN;
    if (r2.n) pctiles.push(pct);
    const med = (k: "ret" | "dd" | "sharpe") => rr.map((x) => x[k]).sort((p, q) => p - q)[RAND >> 1];
    res[STRATS[5]][y] = { ret: med("ret"), dd: med("dd"), sharpe: med("sharpe"), s2Pctile: pct };
  }
  const agg = (s: string) => {
    const ys = Object.values(res[s]).filter(Boolean) as any[];
    const avg = ys.reduce((a, x) => a + x.ret, 0) / ys.length;
    return { avg, worst: Math.min(...ys.map((x) => x.ret)), maxDD: Math.max(...ys.map((x) => x.dd)), sharpe: ys.reduce((a, x) => a + x.sharpe, 0) / ys.length,
      beatS0: Object.keys(YEARS).filter((y) => res[s][y] && res[STRATS[0]][y] && res[s][y].ret > res[STRATS[0]][y].ret).length };
  };
  const avgPct = pctiles.reduce((a, b) => a + b, 0) / pctiles.length;
  md.push(`\n### ${g} (${syms.length} stocks: ${syms.join(" ")})\n`);
  md.push(`Signals A/B per year: ${Object.entries(counts).map(([y, c]) => `${y} ${c}`).join(", ")}. S2 percentile vs random per year: ${Object.keys(YEARS).map((y) => fmt(res[STRATS[5]][y].s2Pctile, 0)).join(" / ")} (avg ${fmt(avgPct, 0)}).\n`);
  md.push("| Strategy | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Avg/yr | Worst yr | Max DD | Avg Sharpe | Yrs > S0 |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  const A: Record<string, any> = {};
  for (const s of STRATS) {
    A[s] = agg(s);
    md.push(`| ${s} | ${Object.keys(YEARS).map((y) => fmt(res[s][y]?.ret, 0) + "%").join(" | ")} | ${fmt(A[s].avg)}% | ${fmt(A[s].worst, 0)}% | ${fmt(A[s].maxDD, 0)}% | ${fmt(A[s].sharpe, 2)} | ${s.startsWith("S0") ? "–" : A[s].beatS0 + "/6"} |`);
  }
  const c = (s: string) => `${fmt(A[s].avg, 0)}% / ${fmt(A[s].maxDD, 0)}%`;
  summary.push(`| ${g} | ${syms.length} | ${c(STRATS[0])} | ${c(STRATS[1])} | ${c(STRATS[3])} | ${c(STRATS[4])} | ${c(STRATS[5])} | ${fmt(avgPct, 0)} | ${Object.values(counts).join(", ")} |`);
  out.results[g] = { res, agg: A, counts, s2AvgPctile: avgPct };
  console.log(g.padEnd(36), STRATS.map((s) => `${s.split(" ")[0]} ${fmt(A[s].avg, 0)}/${fmt(A[s].maxDD, 0)}/${fmt(A[s].sharpe, 2)}`).join("  "), "pct", fmt(avgPct, 0));
}
writeFileSync(DIR + "r5-results.json", JSON.stringify(out, (k, v) => (typeof v === "number" ? +v.toFixed(4) : v), 1));
writeFileSync("/dev/null",
  "| Group | n | S0 avg/yr / worst DD | S1 (20d) | S2 A1+trail | S3 B2+trail | S4 random median | S2 avg random pctile | Signals A/B 2021…2026 |\n|---|---:|---|---|---|---|---|---:|---|\n" +
  summary.join("\n") + "\n\n## Per group\n" + md.join("\n") + "\n");
console.log("dropped", dropped.join(" "));
