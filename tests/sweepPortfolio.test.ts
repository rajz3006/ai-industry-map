import assert from "node:assert/strict";
import { test } from "node:test";
import {
  correlation,
  equalWeightBuyAndHold,
  rankCandidates,
  simulatePortfolio,
  thinCurve,
  type PortfolioCandidate,
} from "../src/lib/sweep/portfolio.ts";
import type { SweepBar, Trade, TradeLeg } from "../src/lib/sweep/types.ts";

const DATES = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10));

/** Flat bars at `price` (zero return variance → the correlation cap never fires). */
function flatBars(price = 10): SweepBar[] {
  return DATES.map((date) => ({ date, open: price, high: price, low: price, close: price, volume: 1000 }));
}

function trade(p: {
  side?: "long" | "short";
  entryDay: number;
  exitDay?: number;
  entry?: number;
  risk?: number;
  riskAtr?: number;
  dispRvol?: number | null;
  legs?: TradeLeg[];
  signalClose?: number;
}): Trade {
  const side = p.side ?? "long";
  const entry = p.entry ?? 10;
  const risk = p.risk ?? 1;
  const exitDay = p.exitDay ?? 20;
  const legs: TradeLeg[] = p.legs ?? [
    { fraction: 1, date: DATES[exitDay], index: exitDay, price: entry, reason: "time", atOpen: false },
  ];
  return {
    id: `${side}-${p.entryDay}`, setupId: `${side}-${p.entryDay}`, side, status: "closed",
    sweepDate: DATES[0], signalDate: DATES[p.entryDay - 1], signalIndex: p.entryDay - 1,
    entryDate: DATES[p.entryDay], entryIndex: p.entryDay, entry, stop: side === "long" ? entry - risk : entry + risk, risk,
    riskAtr: p.riskAtr ?? 1, dispRvol: p.dispRvol ?? 2, partialLevel: entry + risk, partialDone: false, partialDate: null, partialPrice: null,
    target: entry + 2 * risk, targetType: "fallback", targetPool: null, timeStopDate: null,
    exitDate: DATES[exitDay], exitIndex: exitDay, exitPrice: entry, exitReason: "time", legs, rMultiple: 0, daysHeld: exitDay - p.entryDay,
    gapSkipped: false, signalClose: p.signalClose ?? entry, sma200AtSignal: null, trend: null, currentStop: null, daysLeft: null,
  };
}

function cand(symbol: string, sector: string, t: Trade): PortfolioCandidate {
  return { symbol, sector, trade: t };
}

function run(cands: PortfolioCandidate[], params = {}, barsFor?: Record<string, SweepBar[]>) {
  const bars: Record<string, SweepBar[]> = barsFor ?? {};
  for (const c of cands) bars[c.symbol] ??= flatBars(c.trade.entry);
  return simulatePortfolio({ candidates: cands, bars, startDate: DATES[0], params, costs: { slippageBps: 0, stopSlippageBps: 0, commissionPerShare: 0 } });
}

test("caps: the 6th same-day signal is skipped at 5 open trades", () => {
  const cands = ["A", "B", "C", "D", "E", "F"].map((s, i) => cand(s, `sector${i}`, trade({ entryDay: 2, riskAtr: 1 + i / 10 })));
  const r = run(cands);
  assert.equal(r.signals, 6);
  assert.equal(r.tradesTaken, 5);
  assert.equal(r.skippedByCap.maxOpenTrades, 1);
  // The worst-ranked (largest R/ATR) is the one left out.
  assert.ok(!r.trades.some((t) => t.symbol === "F"));
});

test("caps: a position that closed frees its slot for a later signal", () => {
  const cands = ["A", "B", "C", "D", "E"].map((s, i) => cand(s, `s${i}`, trade({ entryDay: 2, exitDay: i === 0 ? 3 : 20 })));
  cands.push(cand("F", "s5", trade({ entryDay: 5 })));
  const r = run(cands);
  assert.equal(r.tradesTaken, 6);
  assert.equal(r.skippedByCap.maxOpenTrades, 0);
});

test("caps: the 3rd same-sector trade in the same direction is skipped; the other direction is not", () => {
  const cands = [
    cand("A", "Cloud", trade({ entryDay: 2 })),
    cand("B", "Cloud", trade({ entryDay: 2 })),
    cand("C", "Cloud", trade({ entryDay: 3 })),
    cand("D", "Cloud", trade({ entryDay: 3, side: "short" })),
  ];
  const r = run(cands);
  assert.equal(r.skippedByCap.sector, 1);
  assert.equal(r.tradesTaken, 3);
  assert.ok(!r.trades.some((t) => t.symbol === "C"));
});

test("caps: open risk — a trade at breakeven (after its partial) counts 0", () => {
  // 0.5% risk each; cap 1% → two full-risk trades fill it.
  const params = { maxOpenRiskPct: 0.0101 };
  const partialA: TradeLeg[] = [
    { fraction: 0.5, date: DATES[3], index: 3, price: 11, reason: "partial", atOpen: false },
    { fraction: 0.5, date: DATES[20], index: 20, price: 10, reason: "breakeven", atOpen: false },
  ];
  const withPartial = [
    cand("A", "s1", trade({ entryDay: 2, legs: partialA })),
    cand("B", "s2", trade({ entryDay: 2 })),
    cand("C", "s3", trade({ entryDay: 5 })),
  ];
  const r1 = run(withPartial, params);
  assert.equal(r1.skippedByCap.maxOpenRisk, 0);
  assert.equal(r1.tradesTaken, 3);

  const noPartial = [cand("A", "s1", trade({ entryDay: 2 })), cand("B", "s2", trade({ entryDay: 2 })), cand("C", "s3", trade({ entryDay: 5 }))];
  const r2 = run(noPartial, params);
  assert.equal(r2.skippedByCap.maxOpenRisk, 1);
  assert.equal(r2.tradesTaken, 2);
});

test("caps: one position per symbol, shorts under $5, position size trim", () => {
  const r = run([
    cand("A", "s1", trade({ entryDay: 2 })),
    cand("A", "s1", trade({ entryDay: 4, side: "short" })),
    cand("P", "s2", trade({ entryDay: 4, side: "short", entry: 4, signalClose: 4, risk: 0.5 })),
  ]);
  assert.equal(r.skippedByCap.symbolOpen, 1);
  assert.equal(r.skippedByCap.shortPrice, 1);
  // Tight stop: 0.5% of 100k / 0.01 = 50,000 shares × $10 → trimmed to 20% of equity (2,000 shares).
  const t = run([cand("T", "s1", trade({ entryDay: 2, risk: 0.01 }))]);
  assert.equal(t.skippedByCap.maxPositionSize, 1);
  assert.equal(t.trades[0].shares, 2000);
});

test("caps: correlation above 0.8 with an open same-direction position is skipped", () => {
  const moving = (seed: number) => {
    let p = 10;
    return DATES.map((date, i) => {
      p *= 1 + Math.sin(i * 1.7 + seed) * 0.02;
      return { date, open: p, high: p, low: p, close: p, volume: 1000 };
    });
  };
  const a = moving(0);
  const params = { corrLookback: 25 };
  const cands = [cand("A", "s1", trade({ entryDay: 2, exitDay: 28 })), cand("B", "s2", trade({ entryDay: 25 }))];
  const same = run(cands, params, { A: a, B: a.map((b) => ({ ...b })) });
  assert.equal(same.skippedByCap.correlation, 1);
  const other = run(cands, params, { A: a, B: flatBars() });
  assert.equal(other.skippedByCap.correlation, 0);
});

test("ranking: smallest R/ATR, then highest displacement rvol, then alphabetical", () => {
  const cs = [
    cand("ZZZ", "x", trade({ entryDay: 2, riskAtr: 1, dispRvol: 2 })),
    cand("AAA", "x", trade({ entryDay: 2, riskAtr: 1, dispRvol: 2 })),
    cand("MMM", "x", trade({ entryDay: 2, riskAtr: 1, dispRvol: 3 })),
    cand("BBB", "x", trade({ entryDay: 2, riskAtr: 0.5, dispRvol: 1 })),
  ];
  assert.deepEqual(rankCandidates(cs).map((c) => c.symbol), ["BBB", "MMM", "AAA", "ZZZ"]);
});

test("P&L: a +2 R target compounds equity; curve and CAGR are reported", () => {
  const legs: TradeLeg[] = [{ fraction: 1, date: DATES[5], index: 5, price: 12, reason: "target", atOpen: false }];
  const r = run([cand("A", "s1", trade({ entryDay: 2, legs }))]);
  assert.equal(r.tradesTaken, 1);
  assert.equal(r.finalEquity, 100_000 + 500 * 2); // 500 shares × $2
  assert.equal(r.trades[0].netR, 2);
  assert.equal(r.equityCurve.length, DATES.length);
  assert.ok(r.cagrPct! > 0);
});

test("helpers: correlation, thinning, equal-weight buy and hold", () => {
  close(correlation([1, 2, 3], [2, 4, 6])!, 1);
  close(correlation([1, 2, 3], [3, 2, 1])!, -1);
  assert.equal(correlation([1, 1, 1], [1, 2, 3]), null);
  const curve = Array.from({ length: 1000 }, (_, i) => ({ date: String(i), equity: i }));
  const thin = thinCurve(curve, 600);
  assert.equal(thin.length, 600);
  assert.equal(thin[599].equity, 999);
  const up = DATES.map((date, i) => ({ date, open: 10, high: 10, low: 10, close: i === DATES.length - 1 ? 20 : 10, volume: 1 }));
  const bh = equalWeightBuyAndHold({ bars: { A: up, B: flatBars() } }, DATES, 100_000);
  close(bh.finalEquity, 150_000);
});

function close(a: number, b: number, eps = 1e-9) {
  assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
}
