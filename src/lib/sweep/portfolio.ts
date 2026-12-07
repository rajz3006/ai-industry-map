// Pooled results and the $100,000 portfolio simulation with the spec's caps.
// Pure functions over engine output — no I/O — loadable by `node --test`.
// Spec: docs/SWEEP_STRATEGY_SPEC.md, "Position sizing and portfolio caps" and "Backtest requirements".

import type { Funnel, Side, SweepBar, SweepParams, Trade } from "./types.ts";
import type {
  BacktestTradeRow,
  CapName,
  CostParams,
  EquityPoint,
  PooledSide,
  PooledSymbolRow,
  PortfolioParams,
  PortfolioResult,
  PortfolioTradeRow,
  SweepDataNote,
  SweepPooledResponse,
} from "./apiTypes.ts";
import { DEFAULT_COST_PARAMS, DEFAULT_PORTFOLIO_PARAMS } from "./apiTypes.ts";
import {
  breakdowns,
  computeStats,
  fmtR,
  hashSeed,
  MIN_TRADES_FOR_EDGE,
  netEntryPrice,
  netExitPrice,
  randomEntryBaseline,
  sideVerdict,
  sortByExit,
  sumFunnels,
  type RandomEntryInput,
  type StatOptions,
} from "./report.ts";

// ---------------------------------------------------------------------------
// Portfolio simulation
// ---------------------------------------------------------------------------

/** One engine trade offered to the portfolio (closed, or open at the last bar). */
export interface PortfolioCandidate {
  symbol: string;
  sector: string; // the map category
  trade: Trade;
}

export interface PortfolioInput {
  candidates: readonly PortfolioCandidate[];
  /** Split-adjusted bars per symbol: marks open positions to the close, and feeds the correlation cap. */
  bars: Readonly<Record<string, readonly SweepBar[]>>;
  /** First session of the simulation (also the buy-and-hold start). */
  startDate: string;
  params?: Partial<PortfolioParams>;
  costs?: CostParams;
  /** Total-return closes for the equal-weight buy and hold; falls back to split-adjusted closes. */
  totalReturnCloses?: Readonly<Record<string, readonly { date: string; close: number }[]>>;
  /** Max equity-curve points in the result (thinned evenly; the last point is kept). Default 600. */
  maxCurvePoints?: number;
  /** Max taken-trade rows in the result (the latest). Default 200. */
  maxTradeRows?: number;
}

/**
 * Same-day ranking when more signals arrive than free slots: smallest risk in ATR (R / atr_prev),
 * then highest displacement relative volume, then alphabetical.
 */
export function rankCandidates<T extends PortfolioCandidate>(cands: readonly T[]): T[] {
  return [...cands].sort(
    (a, b) =>
      a.trade.riskAtr - b.trade.riskAtr ||
      (b.trade.dispRvol ?? -Infinity) - (a.trade.dispRvol ?? -Infinity) ||
      a.symbol.localeCompare(b.symbol) ||
      a.trade.side.localeCompare(b.trade.side),
  );
}

/** Pearson correlation; null with fewer than 2 points or zero variance. */
export function correlation(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

export function emptyCapCounts(): Record<CapName, number> {
  return { maxOpenTrades: 0, maxOpenRisk: 0, maxPositionSize: 0, sector: 0, correlation: 0, symbolOpen: 0, shortPrice: 0, zeroShares: 0 };
}

interface Position {
  cand: PortfolioCandidate;
  sign: 1 | -1;
  shares: number;
  entryFill: number;
  remaining: number; // fraction of shares still held
  partialDone: boolean;
  riskDollars: number; // shares × R; counts 0 once the stop is at breakeven
  pnl: number;
  legIdx: number;
}

/** Thins a curve evenly to at most `max` points, keeping the first and last. */
export function thinCurve(curve: readonly EquityPoint[], max: number): EquityPoint[] {
  if (curve.length <= max || max < 2) return [...curve];
  const step = (curve.length - 1) / (max - 1);
  const out: EquityPoint[] = [];
  for (let i = 0; i < max; i++) out.push(curve[Math.round(i * step)]);
  return out;
}

function maxDrawdownPctOfCurve(curve: readonly EquityPoint[]): number {
  let peak = -Infinity;
  let dd = 0;
  for (const p of curve) {
    if (p.equity > peak) peak = p.equity;
    if (peak > 0) dd = Math.max(dd, (peak - p.equity) / peak);
  }
  return dd * 100;
}

function cagrPct(start: number, end: number, startDate: string, endDate: string): number | null {
  const days = (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000;
  if (!(days > 0) || !(start > 0) || !(end > 0)) return null;
  return (Math.pow(end / start, 365.25 / days) - 1) * 100;
}

/** Forward-filled close lookup per symbol along a sorted calendar. */
function closeLookup(series: readonly { date: string; close: number }[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of series) m.set(p.date, p.close);
  return m;
}

/**
 * Runs the portfolio: $startEquity, compounding, risk riskPct of equity (marked at the prior
 * close) per trade, with every cap from the spec. Entries fill at the trade's entry open, exits
 * follow the engine's legs (net of costs ×1).
 *
 * Caps are checked against positions open at the end of the signal day (so a position that
 * exits on the entry day still holds its slot), in this order: one position per symbol, short
 * price floor, open trades, sector, correlation, position size (trim), open risk.
 */
export function simulatePortfolio(input: PortfolioInput): PortfolioResult {
  const p: PortfolioParams = { ...DEFAULT_PORTFOLIO_PARAMS, ...input.params };
  const costs = input.costs ?? DEFAULT_COST_PARAMS;
  const maxCurve = input.maxCurvePoints ?? 600;
  const maxRows = input.maxTradeRows ?? 200;

  // Master calendar: every session any symbol traded, from the start date.
  const dateSet = new Set<string>();
  for (const bars of Object.values(input.bars)) for (const b of bars) if (b.date >= input.startDate) dateSet.add(b.date);
  const calendar = [...dateSet].sort();
  const closes: Record<string, Map<string, number>> = {};
  for (const [sym, bars] of Object.entries(input.bars)) closes[sym] = closeLookup(bars);

  const bySymbolCalendar = (sym: string, endIdx: number, len: number): (number | null)[] => {
    const m = closes[sym];
    const out: (number | null)[] = [];
    for (let i = Math.max(0, endIdx - len); i <= endIdx; i++) out.push(m?.get(calendar[i]) ?? null);
    return out;
  };
  const returnsCorr = (a: string, b: string, endIdx: number): number | null => {
    const ca = bySymbolCalendar(a, endIdx, p.corrLookback);
    const cb = bySymbolCalendar(b, endIdx, p.corrLookback);
    const ra: number[] = [];
    const rb: number[] = [];
    for (let i = 1; i < ca.length; i++) {
      const a0 = ca[i - 1];
      const a1 = ca[i];
      const b0 = cb[i - 1];
      const b1 = cb[i];
      if (a0 && a1 && b0 && b1) {
        ra.push(a1 / a0 - 1);
        rb.push(b1 / b0 - 1);
      }
    }
    return ra.length >= 20 ? correlation(ra, rb) : null;
  };

  const entriesByDate = new Map<string, PortfolioCandidate[]>();
  for (const c of input.candidates) {
    if (c.trade.status === "gap_skipped" || !(c.trade.risk > 0) || c.trade.entryDate < input.startDate) continue;
    let list = entriesByDate.get(c.trade.entryDate);
    if (!list) entriesByDate.set(c.trade.entryDate, (list = []));
    list.push(c);
  }

  const skipped = emptyCapCounts();
  const open: Position[] = [];
  const takenRows: PortfolioTradeRow[] = [];
  let realized = 0;
  let equityPrev = p.startEquity;
  let signals = 0;
  let tradesTaken = 0;
  const curve: EquityPoint[] = [];
  const lastClose = new Map<string, number>();

  for (let di = 0; di < calendar.length; di++) {
    const d = calendar[di];
    // 1. New entries at today's open, decided on the prior close's book.
    const todays = entriesByDate.get(d);
    if (todays) {
      const sigIdx = Math.max(0, di - 1);
      for (const c of rankCandidates(todays)) {
        signals++;
        const t = c.trade;
        const sameDir = open.filter((q) => q.cand.trade.side === t.side);
        if (open.some((q) => q.cand.symbol === c.symbol)) {
          skipped.symbolOpen++;
          continue;
        }
        if (t.side === "short" && t.signalClose < p.minShortPrice) {
          skipped.shortPrice++;
          continue;
        }
        if (open.length >= p.maxOpenTrades) {
          skipped.maxOpenTrades++;
          continue;
        }
        if (sameDir.filter((q) => q.cand.sector === c.sector).length >= p.maxPerSector) {
          skipped.sector++;
          continue;
        }
        if (sameDir.some((q) => (returnsCorr(c.symbol, q.cand.symbol, sigIdx) ?? 0) > p.maxCorr)) {
          skipped.correlation++;
          continue;
        }
        let shares = Math.floor((p.riskPct * equityPrev) / t.risk);
        const posCap = Math.floor((p.maxPositionPct * equityPrev) / t.entry);
        if (shares > posCap) {
          shares = posCap;
          skipped.maxPositionSize++;
        }
        if (shares < 1) {
          skipped.zeroShares++;
          continue;
        }
        const openRisk = open.reduce((s, q) => s + (q.partialDone ? 0 : q.riskDollars), 0);
        if (openRisk + shares * t.risk > p.maxOpenRiskPct * equityPrev * (1 + 1e-9)) {
          skipped.maxOpenRisk++;
          continue;
        }
        const sign = t.side === "long" ? 1 : -1;
        const pos: Position = {
          cand: c,
          sign,
          shares,
          entryFill: netEntryPrice(t.side, t.entry, costs),
          remaining: 1,
          partialDone: false,
          riskDollars: shares * t.risk,
          pnl: -costs.commissionPerShare * shares,
          legIdx: 0,
        };
        realized -= costs.commissionPerShare * shares;
        open.push(pos);
        tradesTaken++;
      }
    }

    // 2. Exits dated today (stop, partial, breakeven, target, time), in leg order.
    for (let i = open.length - 1; i >= 0; i--) {
      const q = open[i];
      const legs = q.cand.trade.legs;
      while (q.legIdx < legs.length && legs[q.legIdx].date <= d) {
        const leg = legs[q.legIdx++];
        const sh = q.shares * leg.fraction;
        const pnl = sh * q.sign * (netExitPrice(q.cand.trade.side, leg, costs) - q.entryFill) - costs.commissionPerShare * sh;
        realized += pnl;
        q.pnl += pnl;
        q.remaining -= leg.fraction;
        if (leg.reason === "partial") q.partialDone = true;
      }
      if (q.remaining <= 1e-9) {
        open.splice(i, 1);
        const t = q.cand.trade;
        takenRows.push({
          symbol: q.cand.symbol,
          side: t.side,
          entryDate: t.entryDate,
          exitDate: t.exitDate ?? d,
          shares: q.shares,
          netR: q.pnl / q.riskDollars,
          pnl: q.pnl,
        });
      }
    }

    // 3. Mark to the close.
    let unreal = 0;
    for (const q of open) {
      const cl = closes[q.cand.symbol]?.get(d);
      if (cl !== undefined) lastClose.set(q.cand.symbol, cl);
      const mark = cl ?? lastClose.get(q.cand.symbol) ?? q.cand.trade.entry;
      unreal += q.shares * q.remaining * q.sign * (mark - q.entryFill);
    }
    const equity = p.startEquity + realized + unreal;
    curve.push({ date: d, equity });
    equityPrev = equity;
  }

  const startDate = calendar[0] ?? input.startDate;
  const endDate = calendar[calendar.length - 1] ?? input.startDate;
  const finalEquity = curve.length ? curve[curve.length - 1].equity : p.startEquity;
  return {
    params: p,
    startDate,
    endDate,
    startEquity: p.startEquity,
    finalEquity,
    totalReturnPct: (finalEquity / p.startEquity - 1) * 100,
    cagrPct: cagrPct(p.startEquity, finalEquity, startDate, endDate),
    maxDrawdownPct: maxDrawdownPctOfCurve(curve),
    tradesTaken,
    signals,
    skippedByCap: skipped,
    equityCurve: thinCurve(curve, maxCurve),
    trades: takenRows.slice(-maxRows),
    buyAndHold: equalWeightBuyAndHold(input, calendar, p.startEquity, maxCurve),
  };
}

/**
 * Equal-weight buy and hold of every symbol that has a close on the first session, never
 * rebalanced, marked daily (forward-filled). Total-return closes when given, else split-adjusted.
 */
export function equalWeightBuyAndHold(
  input: Pick<PortfolioInput, "bars" | "totalReturnCloses">,
  calendar: readonly string[],
  startEquity: number,
  maxCurve = 600,
): PortfolioResult["buyAndHold"] {
  const empty = { finalEquity: startEquity, totalReturnPct: 0, cagrPct: null, maxDrawdownPct: 0, equityCurve: [] };
  if (calendar.length === 0) return empty;
  const first = calendar[0];
  const series: Record<string, Map<string, number>> = {};
  for (const [sym, bars] of Object.entries(input.bars)) {
    const tr = input.totalReturnCloses?.[sym];
    const s = tr && tr.length > 1 ? tr : bars.map((b) => ({ date: b.date, close: b.close }));
    if (s.length && s[0].date <= first) series[sym] = closeLookup(s);
  }
  // Price on the first session: the last close on or before it.
  const holdings: { sym: string; units: number; last: number }[] = [];
  const syms = Object.keys(series).sort();
  for (const sym of syms) {
    const m = series[sym];
    let start = m.get(first);
    if (start === undefined) {
      let best = "";
      for (const d of m.keys()) if (d <= first && d > best) best = d;
      start = best ? m.get(best) : undefined;
    }
    if (start && start > 0) holdings.push({ sym, units: 0, last: start });
  }
  if (holdings.length === 0) return empty;
  const alloc = startEquity / holdings.length;
  for (const h of holdings) h.units = alloc / h.last;
  const curve: EquityPoint[] = [];
  for (const d of calendar) {
    let eq = 0;
    for (const h of holdings) {
      const c = series[h.sym].get(d);
      if (c !== undefined) h.last = c;
      eq += h.units * h.last;
    }
    curve.push({ date: d, equity: eq });
  }
  const finalEquity = curve[curve.length - 1].equity;
  return {
    finalEquity,
    totalReturnPct: (finalEquity / startEquity - 1) * 100,
    cagrPct: cagrPct(startEquity, finalEquity, calendar[0], calendar[calendar.length - 1]),
    maxDrawdownPct: maxDrawdownPctOfCurve(curve),
    equityCurve: thinCurve(curve, maxCurve),
  };
}

// ---------------------------------------------------------------------------
// Pooled report
// ---------------------------------------------------------------------------

/** One symbol's engine output, as the pooled report needs it. */
export interface PooledSymbolInput {
  symbol: string;
  category: string;
  bars: readonly SweepBar[];
  atrPrev: readonly number[];
  /** Closed + open trades from the normal engine run. */
  trades: readonly Trade[];
  openTrades: readonly Trade[];
  /** Report rows (net R) of the closed trades. */
  rows: readonly BacktestTradeRow[];
  /** Report rows of the displacement-only run. */
  displacementRows: readonly BacktestTradeRow[];
  funnel: { long: Funnel; short: Funnel };
}

export interface PooledOptions {
  params: SweepParams;
  costs?: CostParams;
  portfolio?: Partial<PortfolioParams>;
  totalReturnCloses?: Readonly<Record<string, readonly { date: string; close: number }[]>>;
  randomRuns?: number;
  seed?: number;
  asOfSession: string;
  generatedAt: string;
  dataNote: SweepDataNote;
}

function pooledSide(side: Side, symbols: readonly PooledSymbolInput[], opts: PooledOptions, statOpts: StatOptions, seed: number): PooledSide {
  const rows = symbols.flatMap((s) => s.rows.filter((r) => r.side === side));
  const b = breakdowns(rows, statOpts);
  const disp = sortByExit(symbols.flatMap((s) => s.displacementRows.filter((r) => r.side === side)));
  const randomInputs: RandomEntryInput[] = symbols.map((s) => ({
    bars: s.bars,
    atrPrev: s.atrPrev,
    trades: s.trades.filter((t) => t.side === side && t.status === "closed"),
    side,
  }));
  return {
    side,
    ...b,
    excludingMsft: computeStats(
      sortByExit(rows.filter((r) => r.symbol !== "MSFT")).map((r) => ({ r: r.netR, daysHeld: r.daysHeld, exitReason: r.exitReason })),
      statOpts,
    ),
    funnel: sumFunnels(symbols.map((s) => s.funnel[side])),
    baselines: {
      displacementOnly: computeStats(
        disp.map((r) => ({ r: r.netR, daysHeld: r.daysHeld, exitReason: r.exitReason })),
        statOpts,
      ),
      randomEntry: randomEntryBaseline(randomInputs, opts.params, b.stats.avgR, {
        costs: opts.costs,
        runs: opts.randomRuns,
        seed,
      }),
    },
  };
}

/** Pooled stats (long and short), the per-symbol table, the portfolio run and the verdict. */
export function buildPooledReport(symbols: readonly PooledSymbolInput[], opts: PooledOptions): SweepPooledResponse {
  const costs = opts.costs ?? DEFAULT_COST_PARAMS;
  const seed = opts.seed ?? hashSeed("pooled");
  const statOpts: StatOptions = { riskPct: opts.params.riskPct, seed };
  const long = pooledSide("long", symbols, { ...opts, costs }, statOpts, seed + 1);
  const short = pooledSide("short", symbols, { ...opts, costs }, statOpts, seed + 2);

  const perSymbol: PooledSymbolRow[] = symbols
    .map((s) => {
      const l = s.rows.filter((r) => r.side === "long");
      const sh = s.rows.filter((r) => r.side === "short");
      const lr = l.reduce((a, r) => a + r.netR, 0);
      const sr = sh.reduce((a, r) => a + r.netR, 0);
      return {
        symbol: s.symbol,
        category: s.category,
        longTrades: l.length,
        longTotalR: lr,
        shortTrades: sh.length,
        shortTotalR: sr,
        trades: l.length + sh.length,
        totalR: lr + sr,
      };
    })
    .sort((a, b) => b.totalR - a.totalR || a.symbol.localeCompare(b.symbol));

  // Portfolio start: the earliest first scanned session across symbols.
  let startDate = "";
  for (const s of symbols) {
    const d = s.bars[Math.min(opts.params.scanStart, s.bars.length - 1)]?.date;
    if (d && (startDate === "" || d < startDate)) startDate = d;
  }
  const candidates: PortfolioCandidate[] = symbols.flatMap((s) =>
    [...s.trades, ...s.openTrades].map((trade) => ({ symbol: s.symbol, sector: s.category, trade })),
  );
  const bars: Record<string, readonly SweepBar[]> = {};
  for (const s of symbols) bars[s.symbol] = s.bars;
  const portfolio = simulatePortfolio({
    candidates,
    bars,
    startDate,
    params: opts.portfolio,
    costs,
    totalReturnCloses: opts.totalReturnCloses,
  });

  const totalTrades = long.stats.trades + short.stats.trades;
  const notProven = totalTrades < MIN_TRADES_FOR_EDGE;
  const verdict = [
    `The test for all stocks has ${symbols.length} stocks and ${totalTrades} trades.`,
    ...sideVerdict("long", long.stats, long.baselines.randomEntry, totalTrades),
    ...sideVerdict("short", short.stats, short.baselines.randomEntry, totalTrades),
    notProven
      ? `There are fewer than ${MIN_TRADES_FOR_EDGE} trades. The result is not proven.`
      : `With costs doubled, the long average is ${fmtR(long.statsCosts2x.avgR)} and the short average is ${fmtR(short.statsCosts2x.avgR)}.`,
    `The account grew from $${Math.round(portfolio.startEquity).toLocaleString("en-US")} to $${Math.round(portfolio.finalEquity).toLocaleString("en-US")}. Buy and hold with equal money in each stock grew to $${Math.round(portfolio.buyAndHold.finalEquity).toLocaleString("en-US")}.`,
  ];

  return {
    asOfSession: opts.asOfSession,
    generatedAt: opts.generatedAt,
    params: opts.params,
    costs,
    symbolCount: symbols.length,
    long,
    short,
    perSymbol,
    notProven,
    totalTrades,
    portfolio,
    verdict,
    dataNote: opts.dataNote,
  };
}
