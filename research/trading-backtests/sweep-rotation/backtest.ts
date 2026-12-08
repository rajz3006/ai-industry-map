// Research R1: 2026 rotation test for the Sweep Setups strategy (long only, no stops, 5 slots).
// Reads the data saved by fetch.ts; writes signals, equity-curve CSVs and results.json here.
//
// Signal events. The engine (src/lib/sweep/engine.ts) scans setups one after another: while a
// setup is running or a trade is open it does not look at new sweeps on that side, and a signal
// that falls before a bar it already examined is dropped as "stale". So engine.setups is NOT the
// complete list of signal events. The scan step (trySetup) is internal to engine.ts and there is
// no param to switch the one-trade-per-side block off, so this script replicates trySetup for
// the long side (evalLongSetup below, same rules, same indicators and pools from prepareSweep)
// and runs it on EVERY bar independently. It is checked against the engine: every long setup the
// engine produced (allowRetroactiveSignals: true, so stale signals stay) must come out identical.
// Each evaluation only reads bars up to its signal bar, so there is no look-ahead.
import { readFileSync, writeFileSync } from "node:fs";
import { prepareSweep, runSweepEngine, displacementCheck, type SweepContext } from "../../../src/lib/sweep/engine.ts";
import { unpackBars } from "../../../src/lib/sweep/data.ts";
import { DEFAULT_SWEEP_PARAMS, type SweepBar, type SweepParams, type Trade } from "../../../src/lib/sweep/types.ts";
import { simulatePortfolio, equalWeightBuyAndHold, type PortfolioCandidate } from "../../../src/lib/sweep/portfolio.ts";
import { symbolMeta } from "../../../src/lib/sweep/service.ts";

const DIR = new URL("./", import.meta.url).pathname;
const START = "2026-01-02";
const END = "2026-12-04";
const START_EQ = 100_000;
const SLIP = 5 / 10_000;
const MAX_HOLD = 5;
const SLOT = 0.2;

// ---------------------------------------------------------------------------- data
const uni = JSON.parse(readFileSync(DIR + "data/universe.json", "utf8"));
const etf = JSON.parse(readFileSync(DIR + "data/etf.json", "utf8"));
const symbols: string[] = uni.symbols;
const barsBy: Record<string, SweepBar[]> = {};
for (const s of symbols) {
  const u = uni.universe[s];
  if (u.check.ok) barsBy[s] = unpackBars(u.packed);
}
const okSymbols = Object.keys(barsBy).sort();
const calendar: string[] = (etf.bars.SPY as SweepBar[]).map((b) => b.date).filter((d) => d >= START && d <= END);

// ---------------------------------------------------------------------------- independent long setup evaluation
interface Eval {
  s: number;
  D: number | null; // displacement bar
  m: number | null; // full-signal bar
  X: number; // sweep extreme (low) after step 2
  outcome: "signal" | "failed" | "in_progress";
  failedStep: number | null;
  dispRvol: number | null;
}

/** Copy of engine.ts trySetup for the long view (view space = real prices for longs). */
function evalLongSetup(ctx: SweepContext, s: number, params: SweepParams): Eval | null {
  const { ind, pools } = ctx;
  const view = pools.view("long");
  const { lo, hi, op, cl, hist } = view;
  const vol = ctx.bars.map((b) => b.volume);
  const n = ctx.bars.length;
  const a = ind.atrPrev[s];
  if (!(a > 0)) return null;
  const maxDepth = params.sweepDepthAtr * a;
  let L: number | null = null;
  for (const p of pools.at("long", s)) if (lo[s] < p.v && p.v - lo[s] <= maxDepth && (L === null || p.v < L)) L = p.v;
  if (L === null) return null;
  let X = lo[s];
  const r: Eval = { s, D: null, m: null, X, outcome: "in_progress", failedStep: null, dispRvol: null };
  const fail = (step: number) => ((r.outcome = "failed"), (r.failedStep = step), (r.X = X), r);
  let D = -1;
  for (let k = s; k <= s + params.dispWindow; k++) {
    if (k >= n) return (r.X = X), r;
    if (lo[k] < X) X = lo[k];
    if (L - X > maxDepth) return fail(2);
    const c = displacementCheck({ open: op[k], high: hi[k], low: lo[k], close: cl[k], volume: vol[k] }, L, ind.atrPrev[k], ind.avgVol[k], params);
    if (c.pass) {
      D = k;
      r.D = k;
      r.dispRvol = c.rvol;
      break;
    }
  }
  r.X = X;
  if (D < 0) return fail(2);
  if (params.displacementOnly) return (r.outcome = "signal"), (r.m = D), r;
  for (let j = D + 1; j <= D + params.holdBars; j++) {
    if (j >= n) return r;
    if (!(cl[j] > L)) return fail(3);
  }
  let maxHigh = -Infinity;
  for (let j = D; j < Math.max(D + params.holdBars, D + 1); j++) maxHigh = Math.max(maxHigh, hi[j]);
  for (let m = Math.max(D + params.holdBars, D + 1); m <= D + params.momWindow; m++) {
    if (m >= n) return r;
    if (!(cl[m] > L)) return fail(4);
    if (cl[m] > maxHigh && hist[m] > hist[m - 1]) return (r.outcome = "signal"), (r.m = m), r;
    maxHigh = Math.max(maxHigh, hi[m]);
  }
  return fail(4);
}

// ---------------------------------------------------------------------------- signals
interface SignalEvent {
  type: "A" | "B";
  symbol: string;
  sweepDate: string;
  signalDate: string;
  signalIndex: number;
  entryDate: string;
  entryIndex: number;
  signalClose: number;
  sweepExtreme: number;
  atr: number;
  riskAtr: number;
  dispRvol: number;
}

const P = DEFAULT_SWEEP_PARAMS;
const events: SignalEvent[] = [];
const signalsInYear = { A: 0, B: 0, AonDec4: 0, BonDec4: 0 };
const crossCheck = { engineLongSetups: 0, mismatches: [] as string[], engineLongTrades2026: 0, missingTradeSignals: [] as string[], dispEngineLongTrades2026: 0, missingDispSignals: [] as string[], staleInEngine: 0, engineSetupsSuppressed: 0 };
const engineTrades: PortfolioCandidate[] = [];

for (const sym of okSymbols) {
  const bars = barsBy[sym];
  if (bars.length <= P.scanStart + 1) continue;
  const ctx = prepareSweep(bars, P);
  const n = bars.length;
  const evals = new Map<number, Eval>();
  for (let s = Math.max(P.scanStart, 1); s < n; s++) {
    const e = evalLongSetup(ctx, s, P);
    if (e) evals.set(s, e);
  }
  // Cross-check 1: every long setup of the engine (retroactive signals kept) is reproduced exactly.
  const engRetro = runSweepEngine(bars, { ...P, allowRetroactiveSignals: true }, ctx);
  for (const st of engRetro.setups.filter((x) => x.side === "long")) {
    crossCheck.engineLongSetups++;
    const e = evals.get(st.sweepIndex);
    const ok =
      e && e.outcome === st.outcome && e.D === st.displacementIndex && e.m === st.signalIndex && Math.abs(e.X - st.sweepExtreme) < 1e-9;
    if (!ok) crossCheck.mismatches.push(`${sym} ${st.sweepDate}`);
  }
  // Default engine: its trades (baseline) and its long trades' signal dates (must be in list B).
  const eng = runSweepEngine(bars, P, ctx);
  crossCheck.staleInEngine += eng.setups.filter((x) => x.side === "long" && x.failReason === "stale").length;
  const { category } = symbolMeta(sym);
  for (const t of [...eng.trades, ...eng.openTrades, ...eng.skippedTrades]) {
    if (t.entryDate >= START && t.entryDate <= END && t.status !== "gap_skipped") engineTrades.push({ symbol: sym, sector: category, trade: t as Trade });
  }
  const sigB = new Set<number>();
  const sigA = new Set<number>();
  for (const e of evals.values()) {
    if (e.D !== null) sigA.add(e.D);
    if (e.outcome === "signal" && e.m !== null) sigB.add(e.m);
  }
  for (const t of [...eng.trades, ...eng.openTrades, ...eng.skippedTrades]) {
    if (t.side !== "long" || t.signalDate < START || t.signalDate > END) continue;
    crossCheck.engineLongTrades2026++;
    if (!sigB.has(t.signalIndex)) crossCheck.missingTradeSignals.push(`${sym} ${t.signalDate}`);
  }
  const dParams = { ...P, displacementOnly: true };
  const dEng = runSweepEngine(bars, dParams, prepareSweep(bars, dParams));
  for (const t of [...dEng.trades, ...dEng.openTrades, ...dEng.skippedTrades]) {
    if (t.side !== "long" || t.signalDate < START || t.signalDate > END) continue;
    crossCheck.dispEngineLongTrades2026++;
    if (!sigA.has(t.signalIndex)) crossCheck.missingDispSignals.push(`${sym} ${t.signalDate}`);
  }
  // How many 2026 signal bars (B) does the engine's own sequential scan never turn into a setup signal?
  const engSig = new Set(eng.setups.filter((x) => x.side === "long" && x.signalIndex !== null).map((x) => x.signalIndex as number));
  for (const m of sigB) if (bars[m].date >= START && bars[m].date <= END && !engSig.has(m)) crossCheck.engineSetupsSuppressed++;

  // Events: one per (symbol, signal bar); the earliest sweep wins (the setup the engine would track).
  const byKey = new Map<string, SignalEvent>();
  for (const e of [...evals.values()].sort((a, b) => a.s - b.s)) {
    const add = (type: "A" | "B", idx: number) => {
      const date = bars[idx].date;
      if (date < START || date > END) return;
      const key = type + idx;
      if (byKey.has(key)) return;
      if (date === END) {
        if (type === "A") signalsInYear.AonDec4++;
        else signalsInYear.BonDec4++;
      }
      signalsInYear[type]++;
      byKey.set(key, null as unknown as SignalEvent);
      if (idx + 1 >= n) return; // Dec 4 signal: no entry inside the period
      const atr = ctx.ind.atrPrev[idx];
      const stop = e.X - P.stopBufferAtr * atr;
      byKey.set(key, {
        type,
        symbol: sym,
        sweepDate: bars[e.s].date,
        signalDate: date,
        signalIndex: idx,
        entryDate: bars[idx + 1].date,
        entryIndex: idx + 1,
        signalClose: bars[idx].close,
        sweepExtreme: e.X,
        atr,
        riskAtr: (bars[idx].close - stop) / atr,
        dispRvol: e.dispRvol as number,
      });
    };
    if (e.D !== null) add("A", e.D);
    if (e.outcome === "signal" && e.m !== null) add("B", e.m);
  }
  for (const v of byKey.values()) if (v) events.push(v);
}

const evA = events.filter((e) => e.type === "A");
const evB = events.filter((e) => e.type === "B");
const csvSignals = ["type,symbol,sweepDate,signalDate,entryDate,signalClose,sweepExtreme,atr,riskAtr,dispRvol"]
  .concat(events.sort((a, b) => a.type.localeCompare(b.type) || a.signalDate.localeCompare(b.signalDate) || a.symbol.localeCompare(b.symbol)).map((e) =>
    [e.type, e.symbol, e.sweepDate, e.signalDate, e.entryDate, e.signalClose, e.sweepExtreme.toFixed(4), e.atr.toFixed(4), e.riskAtr.toFixed(3), e.dispRvol.toFixed(2)].join(","),
  ))
  .join("\n");
writeFileSync(DIR + "signals-2026.csv", csvSignals + "\n");
writeFileSync(DIR + "data/events.json", JSON.stringify(events)); // full precision, for r2.ts

// ---------------------------------------------------------------------------- rotation simulator
interface Pos {
  symbol: string;
  entryDate: string;
  entryFill: number;
  shares: number;
  cost: number;
  exitDate: string | null;
  exitFill: number | null;
  ret: number | null; // realized, net of costs
  lastClose: number;
}

const barMap: Record<string, Map<string, SweepBar>> = {};
for (const s of okSymbols) barMap[s] = new Map(barsBy[s].map((b) => [b.date, b]));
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
const closeOnOrBefore = (sym: string, date: string) => barMap[sym].get(date)?.close ?? lastCloseBefore(sym, date);

const rank = (a: SignalEvent, b: SignalEvent) => a.riskAtr - b.riskAtr || b.dispRvol - a.dispRvol || a.symbol.localeCompare(b.symbol);

function maxDD(eq: number[]): number {
  let peak = -Infinity, dd = 0;
  for (const v of eq) {
    peak = Math.max(peak, v);
    dd = Math.max(dd, (peak - v) / peak);
  }
  return dd * 100;
}

function ddInfo(curve: { date: string; equity: number }[]) {
  let peak = curve[0], best = { peakDate: "", peak: 0, troughDate: "", trough: 0, dd: 0 };
  for (const c of curve) {
    if (c.equity > peak.equity) peak = c;
    const dd = (peak.equity - c.equity) / peak.equity;
    if (dd > best.dd) best = { peakDate: peak.date, peak: Math.round(peak.equity), troughDate: c.date, trough: Math.round(c.equity), dd };
  }
  const hi = curve.reduce((a, b) => (b.equity > a.equity ? b : a));
  return { ...best, dd: +(best.dd * 100).toFixed(2), highDate: hi.date, high: Math.round(hi.equity) };
}

function runRotation(name: string, evs: SignalEvent[], rule: 0 | 1 | 2) {
  const byEntry = new Map<string, SignalEvent[]>();
  for (const e of evs) {
    const l = byEntry.get(e.entryDate) ?? [];
    l.push(e);
    byEntry.set(e.entryDate, l);
  }
  let cash = START_EQ;
  const held: Pos[] = [];
  const all: Pos[] = [];
  const rotations: { date: string; out: Pos; inn: Pos; outRetAtSwap: number }[] = [];
  const skipped = { held: 0, noLoser: 0, noCash: 0, allBoughtToday: 0 };
  let buys = 0;
  const curve: { date: string; equity: number; cash: number; holdings: string }[] = [];
  let equityPrev = START_EQ;
  for (const d of calendar) {
    const todays = (byEntry.get(d) ?? []).sort(rank);
    for (const ev of todays) {
      if (held.some((p) => p.symbol === ev.symbol)) {
        skipped.held++;
        continue;
      }
      const open = barMap[ev.symbol].get(d)!.open;
      let sold: Pos | null = null;
      let soldRet = 0;
      if (held.length >= MAX_HOLD) {
        const cands = held.filter((p) => p.entryDate !== d);
        if (cands.length === 0) {
          skipped.allBoughtToday++;
          continue;
        }
        let weakest = cands[0], wr = Infinity;
        for (const p of cands) {
          const r = lastCloseBefore(p.symbol, d) / p.entryFill - 1; // judged at the previous close
          if (r < wr) (wr = r), (weakest = p);
        }
        if (rule === 0 || (rule === 1 && !(wr < 0))) {
          skipped.noLoser++;
          continue;
        }
        const sb = barMap[weakest.symbol].get(d);
        const sellPx = (sb ? sb.open : lastCloseBefore(weakest.symbol, d)) * (1 - SLIP);
        cash += weakest.shares * sellPx;
        weakest.exitDate = d;
        weakest.exitFill = sellPx;
        weakest.ret = sellPx / weakest.entryFill - 1;
        held.splice(held.indexOf(weakest), 1);
        sold = weakest;
        soldRet = wr;
      }
      const amount = Math.min(SLOT * equityPrev, cash);
      if (amount < 1) {
        skipped.noCash++;
        continue;
      }
      const fill = open * (1 + SLIP);
      const p: Pos = { symbol: ev.symbol, entryDate: d, entryFill: fill, shares: amount / fill, cost: amount, exitDate: null, exitFill: null, ret: null, lastClose: open };
      cash -= amount;
      held.push(p);
      all.push(p);
      buys++;
      if (sold) rotations.push({ date: d, out: sold, inn: p, outRetAtSwap: soldRet });
    }
    let eq = cash;
    for (const p of held) {
      p.lastClose = closeOnOrBefore(p.symbol, d);
      eq += p.shares * p.lastClose;
    }
    curve.push({ date: d, equity: eq, cash, holdings: held.map((p) => p.symbol).join("|") });
    equityPrev = eq;
  }
  writeFileSync(
    DIR + `equity-${name}.csv`,
    ["date,equity,cash,holdings"].concat(curve.map((c) => `${c.date},${c.equity.toFixed(2)},${c.cash.toFixed(2)},${c.holdings}`)).join("\n") + "\n",
  );
  const endEq = curve.at(-1)!.equity;
  const markRet = (p: Pos) => (p.ret !== null ? p.ret : p.lastClose / p.entryFill - 1);
  const closed = all.filter((p) => p.ret !== null);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  // Rotation scorecard: realized return of the sold holding vs. the replacement's own life,
  // and the like-for-like check: sold stock (open of swap day → Dec 4 close) vs replacement (fill → Dec 4 close).
  const endClose = (sym: string) => closeOnOrBefore(sym, END);
  const rot = rotations.map((r) => {
    const sb = barMap[r.out.symbol].get(r.date);
    const swapOpen = sb ? sb.open : lastCloseBefore(r.out.symbol, r.date);
    return {
      date: r.date,
      out: r.out.symbol,
      inn: r.inn.symbol,
      outRealized: r.out.ret as number,
      innLife: markRet(r.inn),
      outAfter: endClose(r.out.symbol) / swapOpen - 1,
      innAfter: endClose(r.inn.symbol) / r.inn.entryFill - 1,
    };
  });
  writeFileSync(
    DIR + `positions-${name}.csv`,
    ["symbol,entryDate,entryFill,cost,exitDate,exitFill,returnPct,status"]
      .concat(all.map((p) => [p.symbol, p.entryDate, p.entryFill.toFixed(4), p.cost.toFixed(2), p.exitDate ?? "", p.exitFill?.toFixed(4) ?? "", (markRet(p) * 100).toFixed(2), p.ret === null ? "open" : "closed"].join(",")))
      .join("\n") + "\n",
  );
  writeFileSync(
    DIR + `rotations-${name}.csv`,
    ["date,soldSymbol,soldRealizedPct,boughtSymbol,boughtLifePct,soldIfKeptToDec4Pct,boughtHeldToDec4Pct"]
      .concat(rot.map((r) => [r.date, r.out, (r.outRealized * 100).toFixed(2), r.inn, (r.innLife * 100).toFixed(2), (r.outAfter * 100).toFixed(2), (r.innAfter * 100).toFixed(2)].join(",")))
      .join("\n") + "\n",
  );
  const sorted = [...all].sort((a, b) => markRet(b) - markRet(a));
  const fmtPos = (p: Pos) => ({ symbol: p.symbol, entryDate: p.entryDate, exitDate: p.exitDate, retPct: +(markRet(p) * 100).toFixed(2), pnl: +(p.shares * ((p.exitFill ?? p.lastClose) - p.entryFill)).toFixed(0) });
  // Dollar P&L contribution by symbol (all positions), to see if one stock drove the result.
  const pnlBy = new Map<string, number>();
  for (const p of all) pnlBy.set(p.symbol, (pnlBy.get(p.symbol) ?? 0) + p.shares * ((p.exitFill ?? p.lastClose) - p.entryFill));
  const pnlTop = [...pnlBy.entries()].sort((a, b) => b[1] - a[1]);
  return {
    name,
    signals: evs.length,
    endValue: +endEq.toFixed(0),
    returnPct: +((endEq / START_EQ - 1) * 100).toFixed(2),
    maxDDPct: +maxDD(curve.map((c) => c.equity)).toFixed(2),
    ddInfo: ddInfo(curve),
    buys,
    rotations: rotations.length,
    rotationStats: {
      avgSoldRealizedPct: +(avg(rot.map((r) => r.outRealized)) * 100).toFixed(2),
      avgReplacementLifePct: +(avg(rot.map((r) => r.innLife)) * 100).toFixed(2),
      avgSoldIfKeptToDec4Pct: +(avg(rot.map((r) => r.outAfter)) * 100).toFixed(2),
      avgReplacementToDec4Pct: +(avg(rot.map((r) => r.innAfter)) * 100).toFixed(2),
      replacementBeatSoldShare: rot.length ? +((rot.filter((r) => r.innAfter > r.outAfter).length / rot.length) * 100).toFixed(1) : null,
    },
    skipped,
    skippedTotal: skipped.held + skipped.noLoser + skipped.noCash + skipped.allBoughtToday,
    closedPositions: closed.length,
    winRateClosedPct: closed.length ? +((closed.filter((p) => (p.ret as number) > 0).length / closed.length) * 100).toFixed(1) : null,
    endHoldings: held.map(fmtPos),
    endCashPct: +((curve.at(-1)!.cash / endEq) * 100).toFixed(2),
    best: sorted.slice(0, 3).map(fmtPos),
    worst: sorted.slice(-3).reverse().map(fmtPos),
    pnlTop: pnlTop.slice(0, 5).map(([s, v]) => [s, +v.toFixed(0)]),
    pnlBottom: pnlTop.slice(-3).reverse().map(([s, v]) => [s, +v.toFixed(0)]),
    totalPnl: +(endEq - START_EQ).toFixed(0),
  };
}

const runs = [runRotation("A1", evA, 1), runRotation("A2", evA, 2), runRotation("B1", evB, 1), runRotation("B2", evB, 2)];
// Extra reference (not one of the four lead runs): fill the 5 slots, never rotate.
const refRuns = [runRotation("A0-norotation", evA, 0), runRotation("B0-norotation", evB, 0)];

// ---------------------------------------------------------------------------- baselines
function etfBaseline(sym: string) {
  const s = (etf.tr[sym] as { date: string; close: number }[]).filter((p) => p.date >= START && p.date <= END);
  const eq = s.map((p) => (START_EQ * p.close) / s[0].close);
  return { name: `${sym} buy and hold (total return)`, endValue: +eq.at(-1)!.toFixed(0), returnPct: +((eq.at(-1)! / START_EQ - 1) * 100).toFixed(2), maxDDPct: +maxDD(eq).toFixed(2), start: s[0].date, end: s.at(-1)!.date };
}
const ewBars: Record<string, SweepBar[]> = {};
for (const s of okSymbols) if (barMap[s].has(START)) ewBars[s] = barsBy[s];
const ew = equalWeightBuyAndHold({ bars: ewBars, totalReturnCloses: uni.tr }, calendar, START_EQ, 10_000);
const ewRes = { name: `Equal-weight buy and hold, ${Object.keys(ewBars).length} Markets stocks (total return)`, endValue: +ew.finalEquity.toFixed(0), returnPct: +ew.totalReturnPct.toFixed(2), maxDDPct: +ew.maxDrawdownPct.toFixed(2) };

const barsTo = Object.fromEntries(okSymbols.map((s) => [s, barsBy[s].filter((b) => b.date <= END)]));
const orig = (label: string, cands: PortfolioCandidate[]) => {
  const r = simulatePortfolio({ candidates: cands, bars: barsTo, startDate: START, totalReturnCloses: uni.tr, maxCurvePoints: 10_000 });
  const rows = r.trades;
  return {
    name: label,
    endValue: +r.finalEquity.toFixed(0),
    returnPct: +r.totalReturnPct.toFixed(2),
    maxDDPct: +r.maxDrawdownPct.toFixed(2),
    engineTrades: cands.length,
    tradesTaken: r.tradesTaken,
    closedTaken: rows.length,
    winRatePct: rows.length ? +((rows.filter((t) => t.pnl > 0).length / rows.length) * 100).toFixed(1) : null,
    sumNetR: +rows.reduce((a, t) => a + t.netR, 0).toFixed(2),
    skippedByCap: r.skippedByCap,
  };
};
const origLong = orig("Original strategy with stops, long only (spec portfolio, 0.5% risk, caps)", engineTrades.filter((c) => c.trade.side === "long"));
const origBoth = orig("Original strategy with stops, long + short (spec portfolio, 0.5% risk, caps)", engineTrades);
const baselines = [etfBaseline("QQQ"), etfBaseline("SPY"), ewRes, origLong, origBoth];

const out = {
  period: { start: START, end: END, sessions: calendar.length },
  universe: { symbols: symbols.length, withData: okSymbols.length, failed: symbols.filter((s) => !uni.universe[s].check.ok) },
  signalsInYear,
  signalEventsTradable: { A: evA.length, B: evB.length },
  crossCheck: { ...crossCheck, mismatches: crossCheck.mismatches.slice(0, 20), mismatchCount: crossCheck.mismatches.length },
  runs,
  refRuns,
  baselines,
};
writeFileSync(DIR + "results.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
