// Research R10: rule F1 with a $10,000 account, fractional vs WHOLE shares, compound vs yearly withdrawal.
// Built from r9.ts (harness copied from r8.ts) with a WHOLE switch: whole-share signal buys (floor; 0 shares -> skip + log),
// whole-share core (floor per stock at each rebalance; leftover stays in cash; names priced above the per-stock target
// are not held + logged); core sales for funding and withdrawals use whole shares rounded up. 5 bps slippage, $0 commission.
// Writes r10-results.json and equity-R10.csv.
// (from r8.ts) Research R8: forward test of fixes on the point-in-time (PIT) durable lists. Rules fixed up front, no re-tuning.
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
let WHOLE = false;
const LOG = { skippedForPrice: [] as string[], coreNotHeld: new Map<string, number>() };
const START_EQ = 10_000, SLIP = 5 / 10_000;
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
    for (const [s, sh] of this.core) {
      const n = WHOLE ? Math.min(sh, Math.ceil(sh * f)) : sh * f;
      this.cash += n * openOn(s, d) * (1 - SLIP); this.core.set(s, sh - n);
    }
  }
  buy(sym: string, d: string, amt: number) {
    if (this.coreKind !== "none") this.fund(amt, d);
    amt = Math.min(amt, this.cash);
    if (amt < 1) return;
    const fill = openOn(sym, d) * (1 + SLIP);
    if (WHOLE) {
      const n = Math.floor(amt / fill);
      if (n === 0) { LOG.skippedForPrice.push(`${d} ${sym} @${fill.toFixed(2)} (slot $${amt.toFixed(0)})`); return; }
      amt = n * fill;
    }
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
      if (WHOLE) {
        // target whole shares per name; sell the excess first, then buy up to the target while cash lasts
        let cashNow = this.cash;
        const nw = new Map<string, number>();
        for (const s of names) {
          const n = Math.floor(t2 / (openOn(s, d) * (1 + SLIP)));
          if (n === 0) LOG.coreNotHeld.set(s, (LOG.coreNotHeld.get(s) ?? 0) + 1);
          nw.set(s, n);
        }
        for (const [s, sh] of this.core) { const keep = nw.get(s) ?? 0; if (sh > keep) cashNow += (sh - keep) * openOn(s, d) * (1 - SLIP); else nw.set(s, Math.max(keep, sh)); }
        for (const [s, n] of nw) {
          const have = Math.min(this.core.get(s) ?? 0, n), px = openOn(s, d) * (1 + SLIP);
          const buyN = Math.min(n - have, Math.floor(cashNow / px));
          nw.set(s, have + Math.max(0, buyN));
          cashNow -= Math.max(0, buyN) * px;
        }
        this.core = new Map([...nw].filter(([, n]) => n > 0));
        this.cash = cashNow;
        return;
      }
      this.core = new Map(names.map((s) => [s, t2 / openOn(s, d)]));
      this.cash -= ready;
    } else if (ready >= 1 && WHOLE) {
      const per = ready / names.length;
      for (const s of names) { const px = openOn(s, d) * (1 + SLIP), n = Math.floor(per / px); if (n > 0) { this.core.set(s, (this.core.get(s) ?? 0) + n); this.cash -= n * px; } }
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

// ---------------------------------------------------------------- R9: withdrawals
const A0 = "2024-01-02", B0 = "2026-12-04", BASE = 10_000;
const cal = CAL.filter((d) => d >= A0 && d <= B0);
const periodEnd = (kind: "Y" | "Q" | "M", i: number) => {
  if (i >= cal.length - 1) return false;
  const a = cal[i], b = cal[i + 1];
  if (kind === "M") return a.slice(0, 7) !== b.slice(0, 7);
  if (kind === "Y") return a.slice(0, 4) !== b.slice(0, 4);
  const q = (d: string) => d.slice(0, 4) + Math.floor((+d.slice(5, 7) - 1) / 3);
  return q(a) !== q(b);
};
/** Take `amt` out at the open of d: cash first, then the core pro rata, then slots pro rata. Returns $ taken. */
function withdraw(acc: Acct, d: string, amt: number) {
  if (WHOLE) {
    const sellPro = (items: [string, number, (n: number) => void][], need: number) => {
      const v = items.reduce((a, [s, sh]) => a + sh * openOn(s, d) * (1 - SLIP), 0);
      if (need <= 0 || v <= 0) return;
      const f = Math.min(1, need / v);
      for (const [s, sh, set] of items) { const n = Math.min(sh, Math.ceil(sh * f)); acc.cash += n * openOn(s, d) * (1 - SLIP); set(sh - n); }
    };
    sellPro([...acc.core].map(([s, sh]) => [s, sh, (n: number) => acc.core.set(s, n)] as [string, number, (n: number) => void]), amt - acc.cash);
    sellPro(acc.held.map((p) => [p.s, p.sh, (n: number) => { p.sh = n; }] as [string, number, (n: number) => void]), amt - acc.cash);
    const got = Math.min(amt, acc.cash);
    acc.cash -= got;
    return got;
  }
  let got = Math.min(acc.cash, amt);
  acc.cash -= got;
  const coreV = acc.coreVal(d, "open") * (1 - SLIP);
  if (got < amt && coreV > 0) {
    const f = Math.min(1, (amt - got) / coreV);
    for (const [s, sh] of acc.core) { got += sh * f * openOn(s, d) * (1 - SLIP); acc.core.set(s, sh * (1 - f)); }
  }
  const posV = acc.held.reduce((a, p) => a + p.sh * openOn(p.s, d) * (1 - SLIP), 0);
  if (got < amt - 0.01 && posV > 0) {
    const f = Math.min(1, (amt - got) / posV);
    for (const p of acc.held) { got += p.sh * f * openOn(p.s, d) * (1 - SLIP); p.sh *= 1 - f; }
  }
  return got;
}
type Mode = { name: string; every?: "Y" | "Q" | "M"; refill?: boolean };
function runF1(mode: Mode) {
  const acc = new Acct("list");
  let bank = 0, pending = 0;
  const total: number[] = [], account: number[] = [], bankS: number[] = [];
  cal.forEach((d, i) => {
    if (pending > 0) bank += withdraw(acc, d, pending);
    if (pending < 0) { acc.cash += -pending; bank += pending; } // refill: cash goes into the core at this open
    pending = 0;
    acc.signalDay(d, FROZEN, (EVM.get(d) ?? []).filter((e) => e.signalDate >= A0));
    const eq = acc.eqs.at(-1)!;
    // withdrawals/refills happen at the open, so the slot size (equity at the previous close) is corrected for them
    if (mode.every && periodEnd(mode.every, i)) {
      if (eq > BASE) pending = eq - BASE;
      else if (mode.refill && bank > 0) pending = -Math.min(BASE - eq, bank);
    }
    account.push(eq); bankS.push(bank); total.push(eq + bank);
    if (pending > 0) acc.eqPrev = eq - pending; else if (pending < 0) acc.eqPrev = eq - pending;
  });
  return { account, bank: bankS, total, cashPct: (1 - acc.inv.reduce((a, b) => a + b, 0) / acc.inv.length) * 100 };
}
function bh(mode: Mode) {
  const eqs: number[] = [], banks: number[] = [];
  let units = new Map<string, number>(), eq = BASE, bank = 0;
  const last = new Map<string, number>();
  cal.forEach((d, i) => {
    for (const s of Object.keys(S)) { const v = S[s].tr.get(d); if (v !== undefined) last.set(s, v); }
    if (i > 0) { eq = 0; for (const [s, u] of units) eq += u * last.get(s)!; }
    if (i === 0 || d.slice(0, 4) !== cal[i - 1].slice(0, 4)) {
      if (i > 0 && mode.every === "Y") { const prev = eqs.at(-1)!; if (prev > BASE) { const w = (eq * (prev - BASE)) / prev; eq -= w; bank += w * (1 - SLIP); } }
      const live = listOf(d).filter((s) => S[s]?.tr.has(d));
      const tgt = eq / live.length;
      let turn = 0;
      for (const s of live) turn += Math.abs(tgt - (units.get(s) ?? 0) * (last.get(s) ?? 0));
      for (const [s, u] of units) if (!live.includes(s)) turn += u * last.get(s)!;
      eq -= turn * SLIP;
      units = new Map(live.map((s) => [s, eq / live.length / last.get(s)!]));
    }
    eqs.push(eq); banks.push(bank);
  });
  return { account: eqs, bank: banks, total: eqs.map((v, i) => v + banks[i]) };
}
function dd(arr: number[]) {
  let peak = -Infinity, pct = 0, usd = 0;
  for (const v of arr) { peak = Math.max(peak, v); pct = Math.max(pct, (peak - v) / peak); usd = Math.max(usd, peak - v); }
  return { pct: pct * 100, usd };
}
function junePeak(r: { total: number[]; bank: number[] }) {
  const jun = cal.map((d, i) => (d.startsWith("2026-06") ? i : -1)).filter((i) => i >= 0);
  const pi = jun.reduce((a, i) => (r.total[i] > r.total[a] ? i : a), jun[0]);
  let ti = pi; for (let i = pi; i < cal.length; i++) if (r.total[i] < r.total[ti]) ti = i;
  return { peakDate: cal[pi], peak: r.total[pi], troughDate: cal[ti], trough: r.total[ti], loss: r.total[ti] - r.total[pi], bankAtTrough: r.bank[ti] };
}
type R = ReturnType<typeof runF1> & { skipped: string[]; notHeld: Record<string, number> };
const runs: Record<string, R> = {};
const DEF: [string, boolean, "Y" | undefined][] = [
  ["Q0 fractional, compound", false, undefined], ["Q1 fractional, yearly withdrawal", false, "Y"],
  ["Q2 whole shares, compound", true, undefined], ["Q3 whole shares, yearly withdrawal", true, "Y"]];
for (const [name, whole, every] of DEF) {
  WHOLE = whole; LOG.skippedForPrice = []; LOG.coreNotHeld = new Map();
  runs[name] = { ...runF1({ name, every }), skipped: [...LOG.skippedForPrice], notHeld: Object.fromEntries(LOG.coreNotHeld) };
}
const r9 = JSON.parse(readFileSync(DIR + "r9-results.json", "utf8"));
console.log("verify: Q0 x10 =", (runs[DEF[0][0]].total.at(-1)! * 10).toFixed(2), "vs R9 P0", r9["P0 compound"].total, "| Q1 x10 =", (runs[DEF[1][0]].total.at(-1)! * 10).toFixed(2), "vs R9 P1", r9["P1 yearly"].total,
  "| drawdowns x10:", (dd(runs[DEF[0][0]].total).usd * 10).toFixed(0), r9["P0 compound"].ddTotal.usd, (dd(runs[DEF[1][0]].total).usd * 10).toFixed(0), r9["P1 yearly"].ddTotal.usd);
const out: any = {};
const usd = (x: number) => "$" + Math.round(x).toLocaleString("en-US");
console.log("| Run | Account end | Banked | Total | Return | Max DD total (% / $) | Avg cash | Signals skipped for price | Core stocks not held (rebalances) | Gap vs fractional |");
for (const [n, r] of Object.entries(runs)) {
  const t = dd(r.total);
  const frac = n.startsWith("Q2") ? runs[DEF[0][0]] : n.startsWith("Q3") ? runs[DEF[1][0]] : null;
  const gap = frac ? r.total.at(-1)! - frac.total.at(-1)! : 0;
  out[n] = { accountEnd: r.account.at(-1), banked: r.bank.at(-1), total: r.total.at(-1), ret: (r.total.at(-1)! / BASE - 1) * 100, ddPct: t.pct, ddUsd: t.usd, cashPct: r.cashPct, skippedForPrice: r.skipped, coreNotHeld: r.notHeld, gapVsFractional: gap };
  console.log(`| ${n} | ${usd(r.account.at(-1)!)} | ${usd(r.bank.at(-1)!)} | ${usd(r.total.at(-1)!)} | +${out[n].ret.toFixed(1)}% | ${t.pct.toFixed(1)}% / ${usd(t.usd)} | ${r.cashPct.toFixed(1)}% | ${r.skipped.length}${r.skipped.length ? " (" + r.skipped.join("; ") + ")" : ""} | ${Object.entries(r.notHeld).map(([s, c]) => `${s} ${c}`).join(", ") || "–"} | ${frac ? (gap >= 0 ? "+" : "−") + usd(Math.abs(gap)) + " (" + ((gap / frac.total.at(-1)!) * 100).toFixed(1) + "%)" : "–"} |`);
}
writeFileSync(DIR + "r10-results.json", JSON.stringify(out, (k, v) => (typeof v === "number" ? +v.toFixed(2) : v), 1));
writeFileSync(DIR + "equity-R10.csv", ["date,Q0_total,Q1_total,Q2_total,Q3_total"].concat(cal.map((d, i) => [d, ...Object.values(runs).map((r) => r.total[i].toFixed(2))].join(","))).join("\n") + "\n");
