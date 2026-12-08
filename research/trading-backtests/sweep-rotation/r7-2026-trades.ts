// R7 follow-up: the 2026 walk-forward account with full logging (same quarterly settings as r7.ts chose),
// and the frozen rule (A losers 5 slots 20%) on the same 2026 point-in-time list for comparison.
// Writes r7-2026-trades.json and prints compact tables (markdown).
import { readFileSync, writeFileSync } from "node:fs";
import { unpackBars } from "../../../src/lib/sweep/data.ts";
import type { SweepBar } from "../../../src/lib/sweep/types.ts";

const DIR = new URL("./", import.meta.url).pathname;
const START_EQ = 100_000, SLIP = 5 / 10_000, A = "2026-01-02", B = "2026-12-04";
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const etfL = JSON.parse(readFileSync(DIR + "data/r4-etf-long.json", "utf8"));
const etfTr = JSON.parse(readFileSync(DIR + "data/r6-etf-tr.json", "utf8"));
const LIST: string[] = JSON.parse(readFileSync(DIR + "data/r7-pit-lists.json", "utf8")).years["2026"].durable;
interface Ev { type: "A" | "B"; symbol: string; signalDate: string; entryDate: string; riskAtr: number; dispRvol: number }
const EVENTS: Ev[] = JSON.parse(readFileSync(DIR + "data/events-ab-2021-2026.json", "utf8")).filter((e: Ev) => LIST.includes(e.symbol) && e.signalDate >= A && e.entryDate <= B);
const S: Record<string, { bars: SweepBar[]; idx: Map<string, number>; tr: Map<string, number> }> = {};
for (const s of LIST) {
  const bars: SweepBar[] = unpackBars(uni.universe[s].packed);
  S[s] = { bars, idx: new Map(bars.map((b, i) => [b.date, i])), tr: new Map((uni.tr[s] ?? []).map((x: any) => [x.date, x.close])) };
}
const CAL: string[] = (etfL.bars.SPY as SweepBar[]).map((b) => b.date).filter((d) => d >= A && d <= B);
const lbb = (s: string, d: string) => { const b = S[s].bars; let lo = 0, hi = b.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (b[m].date < d) (a = m), (lo = m + 1); else hi = m - 1; } return a; };
const bar = (s: string, d: string) => { const i = S[s].idx.get(d); return i === undefined ? null : S[s].bars[i]; };
const lcb = (s: string, d: string) => S[s].bars[lbb(s, d)].close;
const closeOn = (s: string, d: string) => bar(s, d)?.close ?? lcb(s, d);
const openOn = (s: string, d: string) => bar(s, d)?.open ?? lcb(s, d);

interface Cfg { trail: number; slots: number; rule: 1 | 2; type: "A" | "B" }
const Q: { start: string; cfg: Cfg }[] = [
  { start: "2026-01-02", cfg: { type: "A", rule: 1, slots: 6, trail: 0.15 } },
  { start: "2026-04-01", cfg: { type: "A", rule: 1, slots: 5, trail: 0.15 } },
  { start: "2026-07-01", cfg: { type: "B", rule: 1, slots: 4, trail: 0.2 } },
  { start: "2026-10-01", cfg: { type: "A", rule: 1, slots: 5, trail: 0.2 } },
];
const FROZEN: Cfg = { type: "A", rule: 1, slots: 5, trail: 0.2 };
const cfgAt = (d: string) => [...Q].reverse().find((q) => d >= q.start)!.cfg;

type Trade = { s: string; buyDate: string; buyPx: number; sellDate: string | null; sellPx: number | null; reason: string; pct: number; pnl: number; cost: number };
function sim(cfgOf: (d: string) => Cfg) {
  let cash = START_EQ, eqPrev = START_EQ, pend = new Set<string>();
  const held: { s: string; ed: string; fill: number; sh: number; maxC: number; cost: number }[] = [];
  const trades: Trade[] = [], skipped: { s: string; type: string; entryDate: string; why: string; fwd20: number }[] = [];
  const curve: { d: string; eq: number; inv: number }[] = [];
  const sell = (p: (typeof held)[0], d: string, reason: string) => {
    const px = openOn(p.s, d) * (1 - SLIP);
    cash += p.sh * px; held.splice(held.indexOf(p), 1);
    trades.push({ s: p.s, buyDate: p.ed, buyPx: p.fill, sellDate: d, sellPx: px, reason, pct: (px / p.fill - 1) * 100, pnl: p.sh * px - p.cost, cost: p.cost });
  };
  const weakest = (d: string, exToday: boolean) => { let w: (typeof held)[0] | null = null, wr = Infinity; for (const p of held) { if (exToday && p.ed === d) continue; const r = lcb(p.s, d) / p.fill - 1; if (r < wr) (wr = r), (w = p); } return { w, wr }; };
  const fwd20 = (s: string, d: string) => { const i = S[s].idx.get(d)!; const j = Math.min(i + 20, lbb(s, "2026-12-05")); return (S[s].bars[j].close / S[s].bars[i].open - 1) * 100; };
  const byEntry = new Map<string, Ev[]>();
  for (const e of EVENTS) byEntry.set(e.entryDate, [...(byEntry.get(e.entryDate) ?? []), e]);
  for (const d of CAL) {
    const cfg = cfgOf(d);
    for (const p of [...held]) if (pend.has(p.s)) sell(p, d, "trailing stop");
    pend = new Set();
    while (held.length > cfg.slots) sell(weakest(d, false).w!, d, "slots cut");
    const rank = (a: Ev, b: Ev) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol);
    for (const ev of (byEntry.get(d) ?? []).sort(rank)) {
      if (ev.type !== cfg.type) { skipped.push({ s: ev.symbol, type: ev.type, entryDate: d, why: `type ${ev.type} not used this quarter`, fwd20: fwd20(ev.symbol, d) }); continue; }
      if (held.some((p) => p.s === ev.symbol)) { skipped.push({ s: ev.symbol, type: ev.type, entryDate: d, why: "already held", fwd20: fwd20(ev.symbol, d) }); continue; }
      if (held.length >= cfg.slots) {
        const { w, wr } = weakest(d, true);
        if (!w || (cfg.rule === 1 && !(wr < 0))) { skipped.push({ s: ev.symbol, type: ev.type, entryDate: d, why: "slots full, no holding below entry", fwd20: fwd20(ev.symbol, d) }); continue; }
        sell(w, d, "rotated out");
      }
      const amt = Math.min(eqPrev / cfg.slots, cash);
      if (amt < 1) { skipped.push({ s: ev.symbol, type: ev.type, entryDate: d, why: "no cash", fwd20: fwd20(ev.symbol, d) }); continue; }
      const fill = openOn(ev.symbol, d) * (1 + SLIP);
      held.push({ s: ev.symbol, ed: d, fill, sh: amt / fill, maxC: -Infinity, cost: amt });
      cash -= amt;
    }
    let eq = cash;
    for (const p of held) { const c = closeOn(p.s, d); p.maxC = Math.max(p.maxC, c); eq += p.sh * c; if (c < (1 - cfg.trail) * p.maxC) pend.add(p.s); }
    curve.push({ d, eq, inv: 1 - cash / eq }); eqPrev = eq;
  }
  for (const p of held) { const c = closeOn(p.s, B); trades.push({ s: p.s, buyDate: p.ed, buyPx: p.fill, sellDate: null, sellPx: c, reason: "still open", pct: (c / p.fill - 1) * 100, pnl: p.sh * c - p.cost, cost: p.cost }); }
  trades.sort((a, b) => a.buyDate.localeCompare(b.buyDate) || a.s.localeCompare(b.s));
  return { trades, skipped, curve, end: curve.at(-1)!.eq };
}
const wf = sim(cfgAt), fz = sim(() => FROZEN);

// buy and hold of the 21 (total return, first close -> last close) and QQQ
const d0 = CAL[0];
const live = LIST.filter((s) => S[s].tr.has(d0));
const trAt = (s: string, d: string) => { let v: number | undefined; for (const x of CAL) { if (x > d) break; v = S[s].tr.get(x) ?? v; } return v!; };
const bhCurve = CAL.map((d) => live.reduce((a, s) => a + ((START_EQ / live.length) * (S[s].tr.get(d) ?? trAt(s, d))) / S[s].tr.get(d0)!, 0));
const qm = new Map<string, number>((etfTr.QQQ as any[]).map((x) => [x.date, x.close]));
const qqq = CAL.map((d) => (START_EQ * qm.get(d)!) / qm.get(d0)!);

const f = (x: number, d = 1) => (x >= 0 ? "+" : "") + x.toFixed(d);
const k = (x: number) => (x >= 0 ? "+" : "−") + "$" + Math.abs(x / 1000).toFixed(1) + "k";
const md: string[] = [];
const p = (s: string) => md.push(s);
p(`Walk-forward end $${Math.round(wf.end).toLocaleString("en-US")} (${f((wf.end / START_EQ - 1) * 100)}%), frozen end $${Math.round(fz.end).toLocaleString("en-US")} (${f((fz.end / START_EQ - 1) * 100)}%), buy and hold of the 21 ${f((bhCurve.at(-1)! / START_EQ - 1) * 100)}%, QQQ ${f((qqq.at(-1)! / START_EQ - 1) * 100)}%.\n`);
p("**1. Every trade (walk-forward)**\n\n| Stock | Bought | Price | Sold | Price | Reason | Gain | P&L |\n|---|---|---:|---|---:|---|---:|---:|");
for (const t of wf.trades) p(`| ${t.s} | ${t.buyDate} | ${t.buyPx.toFixed(2)} | ${t.sellDate ?? "–"} | ${t.sellPx!.toFixed(2)} | ${t.reason} | ${f(t.pct)}% | ${k(t.pnl)} |`);
const byStock = (tr: Trade[]) => { const m: Record<string, number> = {}; for (const t of tr) m[t.s] = (m[t.s] ?? 0) + t.pnl; return Object.entries(m).sort((a, b) => a[1] - b[1]); };
const wfBy = byStock(wf.trades);
p(`\n**2. P&L by stock:** ${wfBy.map(([s, v]) => `${s} ${k(v)}`).join(", ")}. Biggest losers: ${wfBy.slice(0, 3).map(([s, v]) => `${s} ${k(v)}`).join(", ")}. Biggest winners: ${wfBy.slice(-3).reverse().map(([s, v]) => `${s} ${k(v)}`).join(", ")}.\n`);
p("**3. Month by month**\n\n| Month | Walk-forward | Buy and hold of the 21 | QQQ | Avg invested |\n|---|---:|---:|---:|---:|");
const months = [...new Set(CAL.map((d) => d.slice(0, 7)))];
let prevI = 0;
const mrow: any[] = [];
for (const m of months) {
  const idx = CAL.map((d, i) => (d.startsWith(m) ? i : -1)).filter((i) => i >= 0), last = idx.at(-1)!;
  const base = (arr: number[]) => (m === months[0] ? START_EQ : arr[prevI]);
  const r = (arr: number[]) => (arr[last] / base(arr) - 1) * 100;
  const inv = idx.reduce((a, i) => a + wf.curve[i].inv, 0) / idx.length * 100;
  p(`| ${m} | ${f(r(wf.curve.map((c) => c.eq)))}% | ${f(r(bhCurve))}% | ${f(r(qqq))}% | ${inv.toFixed(0)}% |`);
  mrow.push({ m, wf: r(wf.curve.map((c) => c.eq)), bh: r(bhCurve), qqq: r(qqq), inv });
  prevI = last;
}
p("\n**4. Skipped signals and their next 20 sessions (entry open → close 20 sessions later)**\n\n| Entry | Stock | Type | Why skipped | +20 sessions |\n|---|---|---|---|---:|");
for (const s of wf.skipped) p(`| ${s.entryDate} | ${s.s} | ${s.type} | ${s.why} | ${f(s.fwd20)}% |`);
const owned = new Set(wf.trades.map((t) => t.s));
const bhBy = live.map((s) => ({ s, ret: (trAt(s, B) / S[s].tr.get(d0)! - 1) * 100 })).map((x) => ({ ...x, contrib: x.ret / live.length })).sort((a, b) => b.contrib - a.contrib);
p(`\n**5. Buy and hold of the 21: contribution by stock (points of the ${f((bhCurve.at(-1)! / START_EQ - 1) * 100)}% total; * = never owned by the walk-forward)**\n\n` +
  bhBy.map((x) => `${x.s}${owned.has(x.s) ? "" : "*"} ${f(x.ret, 0)}% (${f(x.contrib)})`).join(", ") +
  `.\nStocks never owned: ${f(bhBy.filter((x) => !owned.has(x.s)).reduce((a, x) => a + x.contrib, 0))} points; stocks owned at some point: ${f(bhBy.filter((x) => owned.has(x.s)).reduce((a, x) => a + x.contrib, 0))} points.\n`);
const key = (t: Trade) => `${t.s} ${t.buyDate}`;
const wk = new Set(wf.trades.map(key)), fk = new Set(fz.trades.map(key));
p("**6. Walk-forward vs frozen rule (A losers 5 slots 20%) — trades only in one of them**\n\n| Run | Stock | Bought | Sold | Reason | Gain | P&L |\n|---|---|---|---|---|---:|---:|");
for (const t of wf.trades.filter((t) => !fk.has(key(t)))) p(`| walk-forward only | ${t.s} | ${t.buyDate} | ${t.sellDate ?? "–"} | ${t.reason} | ${f(t.pct)}% | ${k(t.pnl)} |`);
for (const t of fz.trades.filter((t) => !wk.has(key(t)))) p(`| frozen only | ${t.s} | ${t.buyDate} | ${t.sellDate ?? "–"} | ${t.reason} | ${f(t.pct)}% | ${k(t.pnl)} |`);
const same = wf.trades.filter((t) => fk.has(key(t))).map((t) => ({ t, u: fz.trades.find((x) => key(x) === key(t))! })).filter(({ t, u }) => t.sellDate !== u.sellDate);
for (const { t, u } of same) p(`| both, different exit | ${t.s} | ${t.buyDate} | WF ${t.sellDate ?? "open"} (${t.reason}) vs frozen ${u.sellDate ?? "open"} (${u.reason}) | | ${f(t.pct)}% vs ${f(u.pct)}% | ${k(t.pnl)} vs ${k(u.pnl)} |`);
const fzBy = byStock(fz.trades);
p(`\nFrozen P&L by stock: ${fzBy.map(([s, v]) => `${s} ${k(v)}`).join(", ")}.`);
console.log(md.join("\n"));
writeFileSync(DIR + "r7-2026-trades.json", JSON.stringify({ list: LIST, quarters: Q, walkforward: { end: wf.end, trades: wf.trades, skipped: wf.skipped, pnlByStock: wfBy }, frozen: { end: fz.end, trades: fz.trades, skipped: fz.skipped, pnlByStock: fzBy }, months: mrow, bhByStock: bhBy }, (k2, v) => (typeof v === "number" ? +v.toFixed(4) : v), 1));
// (the tables above were appended to RESULTS-R7.md once)
