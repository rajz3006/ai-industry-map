// Rule F1 ("Durable rotation") as a pure state machine. Port of the fractional-share path of
// research/trading-backtests/sweep-rotation/r10.ts (Acct.signalDay + coreStep + close, withdraw,
// runF1 with yearly withdrawal). The arithmetic keeps the research's order of operations so a
// simulation reproduces R10 to the cent.
//
// One trading day in F1:
//   OPEN   1. a withdrawal decided at the previous close: cash first, then the core pro rata,
//             then the signal positions pro rata → "banked" (taken out of the trading account).
//          2. sell every position whose close fell below (1 − trail) × its highest close, and
//             every position whose stock left the list.
//          3. signals whose entry is this open, ranked (riskAtr ↑, dispRvol ↓, symbol): skip a stock
//             not in the list or already held; when all slots are full, sell the position with the
//             lowest return to the previous close (not one bought at this open) — only if that
//             return is below 0 — and buy. A buy is slotPct × the account at the previous close;
//             cash pays first, then the core is sold pro rata.
//          4. core: on the first session of a month (or when a core stock left the list) rebalance
//             the core + ready cash to equal weight of the list; on other days put ready cash into
//             the core equally. "Ready" cash excludes money from signal sales at this open (that
//             money goes into the core at the NEXT open).
//   CLOSE  5. highest close and trailing-stop check per position; account value.
//          6. after the last session of a year: plan to take out everything above startCapital
//             at the next open; the slot size for that open uses the account after the withdrawal.
//
// planSession(state, md, config) runs CLOSE for md.session (if any) and then OPEN for md.next.
// In a simulation md's open prices are the real next opens (+ slippage); live they are the last
// close (an estimate: the orders go out as market orders and the real fills are applied later by
// applyFills).
//
// Relative imports with `.ts` extensions and no `next/*` imports: runs under `node --test`.

import type { DurableConfig } from "./config.ts";
import { rankEvents } from "./events.ts";

export interface SlotPosition {
  symbol: string;
  /** The session of the buy (its open). */
  entryDate: string;
  /** Buy price per share (slippage included in a simulation; the real average fill live). */
  fill: number;
  shares: number;
  /** Highest close since the buy (null before the first close). */
  maxClose: number | null;
}

export interface DurableState {
  v: 1;
  cash: number;
  /** Core shares per stock. A stock can stay with 0 shares until the next rebalance (as in R10). */
  core: Record<string, number>;
  slots: SlotPosition[];
  /** Stocks whose trailing stop triggered at the last close (sold at the next open). */
  trailHits: string[];
  /** Money taken out of the trading account so far. */
  bank: number;
  /** Withdrawal to do at the next open (0 = none). */
  pendingWithdrawal: number;
  /** Slot sizing base: the account at the previous close, less a pending withdrawal. */
  eqPrev: number;
  /** Trading account value at the last close (cash + positions + core). */
  equity: number;
  /** Last session whose close was applied. */
  lastClose: string | null;
  /** Session of the last open that was planned/applied. */
  lastOpen: string | null;
}

export interface SignalInput {
  symbol: string;
  signalDate: string;
  entryDate: string;
  riskAtr: number;
  dispRvol: number;
}

/** Market data for one planSession step. */
export interface SessionMarketData {
  /** The session that just closed (CLOSE step); null = nothing to close (start). */
  session: string | null;
  /** Close of `session` for a symbol (the last close on or before it). */
  close: (symbol: string) => number;
  /** True when `session` is the last session of its year. */
  yearEnd: boolean;
  /** The session whose open the plan is for; null = close only. */
  next: string | null;
  /** Open price at `next` (simulation: the real open; live: an estimate, the last close). */
  open: (symbol: string) => number;
  /** The last close before `next`. */
  prevClose: (symbol: string) => number;
  /** True when the stock trades at `next` (a list stock without a bar is left out of the core). */
  trades: (symbol: string) => boolean;
  /** True when `next` is the first session of its month. */
  monthStart: boolean;
  /** The list in force at `next`. */
  list: readonly string[];
  /** A signals whose entry is `next`. */
  events: readonly SignalInput[];
  /** Slippage per side (simulation only; 0 live). */
  slippage: number;
}

export type TradeReason = "withdraw" | "trail" | "list" | "extra" | "swap" | "signal" | "fund" | "rebalance" | "add";

/** One bucket-level trade at the open (a simulation fills it exactly; live it is part of a net order). */
export interface BucketTrade {
  bucket: "slot" | "core";
  side: "buy" | "sell";
  symbol: string;
  shares: number;
  /** Price used (open ± slippage in a simulation; the estimate live). */
  price: number;
  reason: TradeReason;
}

/** One order per stock: the net of every bucket trade in that stock at this open. */
export interface PlannedOrder {
  symbol: string;
  side: "buy" | "sell";
  /** Shares to sell (sell orders). */
  qty: number;
  /** Dollars to buy (buy orders). */
  notional: number;
  /** The price the plan used (live: the last close). */
  estPrice: number;
  reasons: TradeReason[];
}

export interface PlanLogEntry {
  date: string;
  text: string;
}

export interface PlanResult {
  /** Net orders for the open of md.next (empty when md.next is null). */
  orders: PlannedOrder[];
  /** Bucket trades behind the orders. */
  trades: BucketTrade[];
  /** The state after the CLOSE step (before the open): the base that applyFills starts from. */
  afterClose: DurableState;
  /** The state after the planned open (live: estimated until applyFills). */
  newState: DurableState;
  log: PlanLogEntry[];
}

export function initialState(config: Pick<DurableConfig, "startCapital">): DurableState {
  return {
    v: 1,
    cash: config.startCapital,
    core: {},
    slots: [],
    trailHits: [],
    bank: 0,
    pendingWithdrawal: 0,
    eqPrev: config.startCapital,
    equity: config.startCapital,
    lastClose: null,
    lastOpen: null,
  };
}

export function cloneState(s: DurableState): DurableState {
  return { ...s, core: { ...s.core }, slots: s.slots.map((p) => ({ ...p })), trailHits: [...s.trailHits] };
}

// --- CLOSE --------------------------------------------------------------------------------------

/** Step 5 + 6 on a copy of `state`. */
export function closeStep(
  state: DurableState,
  session: string,
  close: (symbol: string) => number,
  yearEnd: boolean,
  config: Pick<DurableConfig, "trailPct" | "withdraw" | "startCapital">,
  log: PlanLogEntry[] = []
): DurableState {
  const s = cloneState(state);
  let pos = 0;
  const hits = new Set(s.trailHits);
  for (const p of s.slots) {
    const c = close(p.symbol);
    p.maxClose = p.maxClose === null ? c : Math.max(p.maxClose, c);
    pos += p.shares * c;
    if (c < (1 - config.trailPct) * p.maxClose && !hits.has(p.symbol)) {
      hits.add(p.symbol);
      log.push({ date: session, text: `${p.symbol}: the close ${c.toFixed(2)} is below the stop ${((1 - config.trailPct) * p.maxClose).toFixed(2)}. Sell at the next open.` });
    }
  }
  s.trailHits = [...hits];
  let cv = 0;
  for (const [sym, sh] of Object.entries(s.core)) cv += sh * close(sym);
  const eq = s.cash + pos + cv;
  s.equity = eq;
  s.eqPrev = eq;
  s.lastClose = session;
  if (config.withdraw === "yearly" && yearEnd && eq > config.startCapital) {
    s.pendingWithdrawal = eq - config.startCapital;
    s.eqPrev = eq - s.pendingWithdrawal;
    log.push({ date: session, text: `End of the year: take out ${s.pendingWithdrawal.toFixed(2)} (the part above ${config.startCapital}) at the next open.` });
  }
  return s;
}

// --- OPEN ---------------------------------------------------------------------------------------

/** Steps 1–4 on a copy of `state`. */
export function openStep(
  state: DurableState,
  md: SessionMarketData,
  config: Pick<DurableConfig, "slots" | "slotPct" | "swapOnlyLosers">,
  log: PlanLogEntry[] = []
): { state: DurableState; trades: BucketTrade[] } {
  const d = md.next as string;
  const SLIP = md.slippage;
  const s = cloneState(state);
  const trades: BucketTrade[] = [];
  let newCash = 0;
  const open = md.open;
  const coreKeys = () => Object.keys(s.core);
  const sellSlot = (p: SlotPosition, reason: TradeReason) => {
    const v = p.shares * open(p.symbol) * (1 - SLIP);
    s.cash += v;
    newCash += v;
    s.slots.splice(s.slots.indexOf(p), 1);
    trades.push({ bucket: "slot", side: "sell", symbol: p.symbol, shares: p.shares, price: open(p.symbol) * (1 - SLIP), reason });
  };
  const coreSell = (sym: string, n: number, reason: TradeReason) => {
    if (n > 0) trades.push({ bucket: "core", side: "sell", symbol: sym, shares: n, price: open(sym) * (1 - SLIP), reason });
  };

  // 1. withdrawal (r10.ts `withdraw`, fractional path)
  if (s.pendingWithdrawal > 0) {
    const amt = s.pendingWithdrawal;
    let got = Math.min(s.cash, amt);
    s.cash -= got;
    let coreV = 0;
    for (const [sym, sh] of Object.entries(s.core)) coreV += sh * open(sym);
    coreV *= 1 - SLIP;
    if (got < amt && coreV > 0) {
      const f = Math.min(1, (amt - got) / coreV);
      for (const [sym, sh] of Object.entries(s.core)) {
        got += sh * f * open(sym) * (1 - SLIP);
        s.core[sym] = sh * (1 - f);
        coreSell(sym, sh * f, "withdraw");
      }
    }
    const posV = s.slots.reduce((a, p) => a + p.shares * open(p.symbol) * (1 - SLIP), 0);
    if (got < amt - 0.01 && posV > 0) {
      const f = Math.min(1, (amt - got) / posV);
      for (const p of s.slots) {
        got += p.shares * f * open(p.symbol) * (1 - SLIP);
        trades.push({ bucket: "slot", side: "sell", symbol: p.symbol, shares: p.shares * f, price: open(p.symbol) * (1 - SLIP), reason: "withdraw" });
        p.shares *= 1 - f;
      }
    }
    s.bank += got;
    log.push({ date: d, text: `Take out ${got.toFixed(2)}. Total taken out: ${s.bank.toFixed(2)}.` });
    s.pendingWithdrawal = 0;
  }

  // 2. trail and list sells
  const univ = new Set(md.list);
  const hits = new Set(s.trailHits);
  for (const p of [...s.slots]) {
    if (hits.has(p.symbol)) sellSlot(p, "trail");
    else if (!univ.has(p.symbol)) sellSlot(p, "list");
  }
  s.trailHits = [];
  const weakest = (exToday: boolean) => {
    let w: SlotPosition | null = null;
    let wr = Infinity;
    for (const p of s.slots) {
      if (exToday && p.entryDate === d) continue;
      const r = md.prevClose(p.symbol) / p.fill - 1;
      if (r < wr) {
        wr = r;
        w = p;
      }
    }
    return { w, wr };
  };
  while (s.slots.length > config.slots) sellSlot(weakest(false).w as SlotPosition, "extra");

  // 3. signals
  const fund = (amt: number) => {
    if (s.cash >= amt || coreKeys().length === 0) return;
    let cv = 0;
    for (const [sym, sh] of Object.entries(s.core)) cv += sh * open(sym);
    const need = amt - s.cash;
    const f = Math.min(1, need / (cv * (1 - SLIP)));
    for (const [sym, sh] of Object.entries(s.core)) {
      const n = sh * f;
      s.cash += n * open(sym) * (1 - SLIP);
      s.core[sym] = sh - n;
      coreSell(sym, n, "fund");
    }
  };
  for (const ev of rankEvents(md.events)) {
    if (!univ.has(ev.symbol) || s.slots.some((p) => p.symbol === ev.symbol)) continue;
    if (s.slots.length >= config.slots) {
      const { w, wr } = weakest(true);
      if (!w || (config.swapOnlyLosers && !(wr < 0))) {
        log.push({ date: d, text: `${ev.symbol}: signal skipped. All ${config.slots} places are full and no position is at a loss.` });
        continue;
      }
      log.push({ date: d, text: `${ev.symbol}: replaces ${w.symbol} (${(wr * 100).toFixed(1)}% at the last close).` });
      sellSlot(w, "swap");
    }
    let amt = s.eqPrev * config.slotPct;
    fund(amt);
    amt = Math.min(amt, s.cash);
    if (amt < 1) {
      log.push({ date: d, text: `${ev.symbol}: signal skipped. There is no money for it.` });
      continue;
    }
    const fill = open(ev.symbol) * (1 + SLIP);
    s.slots.push({ symbol: ev.symbol, entryDate: d, fill, shares: amt / fill, maxClose: null });
    s.cash -= amt;
    trades.push({ bucket: "slot", side: "buy", symbol: ev.symbol, shares: amt / fill, price: fill, reason: "signal" });
    log.push({ date: d, text: `${ev.symbol}: buy for ${amt.toFixed(2)} (signal on ${ev.signalDate}).` });
  }

  // 4. core
  const ready = Math.max(0, s.cash - newCash);
  const names = md.list.filter((sym) => md.trades(sym));
  const before = { ...s.core };
  if (md.monthStart || coreKeys().some((sym) => !names.includes(sym))) {
    const cur = new Map(Object.entries(s.core).map(([sym, sh]) => [sym, sh * open(sym)] as [string, number]));
    const total = [...cur.values()].reduce((a, b) => a + b, 0) + ready;
    if (total >= 1 && names.length > 0) {
      const tgt = total / names.length;
      let turn = 0;
      for (const sym of new Set([...names, ...cur.keys()])) turn += Math.abs((names.includes(sym) ? tgt : 0) - (cur.get(sym) ?? 0));
      const net = total - turn * SLIP;
      const t2 = net / names.length;
      s.core = Object.fromEntries(names.map((sym) => [sym, t2 / open(sym)]));
      s.cash -= ready;
      for (const sym of new Set([...Object.keys(before), ...names])) {
        const dlt = (s.core[sym] ?? 0) - (before[sym] ?? 0);
        if (dlt > 0) trades.push({ bucket: "core", side: "buy", symbol: sym, shares: dlt, price: open(sym), reason: "rebalance" });
        else if (dlt < 0) coreSell(sym, -dlt, "rebalance");
      }
    }
  } else if (ready >= 1 && names.length > 0) {
    const per = (ready * (1 - SLIP)) / names.length;
    for (const sym of names) {
      s.core[sym] = (s.core[sym] ?? 0) + per / open(sym);
      trades.push({ bucket: "core", side: "buy", symbol: sym, shares: per / open(sym), price: open(sym), reason: "add" });
    }
    s.cash -= ready;
  }
  s.lastOpen = d;
  return { state: s, trades };
}

/** Net bucket trades into one order per stock (Alpaca refuses opposite orders in one stock). */
export function netOrders(before: DurableState, after: DurableState, trades: readonly BucketTrade[], estPrice: (symbol: string) => number): PlannedOrder[] {
  const held = (st: DurableState, sym: string) => (st.core[sym] ?? 0) + st.slots.filter((p) => p.symbol === sym).reduce((a, p) => a + p.shares, 0);
  const syms = [...new Set(trades.map((t) => t.symbol))].sort();
  const out: PlannedOrder[] = [];
  for (const sym of syms) {
    const dlt = held(after, sym) - held(before, sym);
    const px = estPrice(sym);
    const reasons = [...new Set(trades.filter((t) => t.symbol === sym).map((t) => t.reason))];
    if (dlt < 0) out.push({ symbol: sym, side: "sell", qty: -dlt, notional: -dlt * px, estPrice: px, reasons });
    else if (dlt > 0) out.push({ symbol: sym, side: "buy", qty: dlt, notional: dlt * px, estPrice: px, reasons });
  }
  return out;
}

/** CLOSE for md.session (if any), then OPEN for md.next (if any). Pure. */
export function planSession(state: DurableState, md: SessionMarketData, config: DurableConfig): PlanResult {
  const log: PlanLogEntry[] = [];
  const afterClose = md.session ? closeStep(state, md.session, md.close, md.yearEnd, config, log) : cloneState(state);
  if (!md.next) return { orders: [], trades: [], afterClose, newState: afterClose, log };
  const { state: newState, trades } = openStep(afterClose, md, config, log);
  return { orders: netOrders(afterClose, newState, trades, md.open), trades, afterClose, newState, log };
}

// --- live fills ---------------------------------------------------------------------------------

/** What really happened to one stock's net order. `filledQty` > 0 for buys and sells alike. */
export interface FillReport {
  symbol: string;
  /**
   * "filled": the broker filled filledQty at avgPrice (a part fill too).
   * "internal": no order was needed (under $1): the bot moves shares between its own buckets.
   * "none": refused, canceled, expired with nothing filled, or not sent → the stock goes back.
   */
  kind: "filled" | "internal" | "none";
  filledQty: number;
  avgPrice: number;
}

/**
 * Apply real fills to a plan: start from the state after the close and the planned state, and fix
 * each traded stock with its real fill. A stock with no fill goes back to its pre-open holdings
 * (cash too). A filled stock: a new signal position gets the real price (shares = planned dollars
 * ÷ real price), a sold signal position is gone, and the core takes the rest of the real quantity.
 * Cash moves by the real money instead of the planned money. An "internal" report (an order
 * under $1 that was not sent) counts as a fill of 0 shares at the planned price.
 */
export function applyFills(
  afterClose: DurableState,
  planned: DurableState,
  orders: readonly PlannedOrder[],
  fills: readonly FillReport[],
  log: PlanLogEntry[] = [],
  date = planned.lastOpen ?? ""
): DurableState {
  const s = cloneState(planned);
  const bySym = new Map(fills.map((f) => [f.symbol, f]));
  for (const o of orders) {
    const f = bySym.get(o.symbol);
    const sign = o.side === "buy" ? 1 : -1;
    const plannedFlow = -sign * o.qty * o.estPrice;
    const pre = afterClose.slots.find((p) => p.symbol === o.symbol) ?? null;
    const post = s.slots.find((p) => p.symbol === o.symbol) ?? null;
    if (!f || f.kind === "none" || (f.kind === "filled" && !(f.filledQty > 0))) {
      // revert this stock to the pre-open holdings
      s.slots = s.slots.filter((p) => p.symbol !== o.symbol);
      if (pre) s.slots.push({ ...pre });
      if (afterClose.core[o.symbol] !== undefined) s.core[o.symbol] = afterClose.core[o.symbol];
      else delete s.core[o.symbol];
      s.cash -= plannedFlow;
      log.push({ date, text: `${o.symbol}: the ${o.side} order did not fill. The holdings stay as before.` });
      continue;
    }
    const F = f.kind === "internal" ? 0 : sign * f.filledQty;
    const P = f.kind === "internal" ? o.estPrice : f.avgPrice;
    const isNew = post !== null && post.entryDate === date && (pre === null || pre.entryDate !== date);
    if (post && isNew) {
      const dollars = post.shares * post.fill;
      post.fill = P;
      post.shares = dollars / P;
    }
    const slotDelta = (post?.shares ?? 0) - (pre?.shares ?? 0);
    let core = (afterClose.core[o.symbol] ?? 0) + F - slotDelta;
    if (core < 0) {
      if (post && isNew) {
        post.shares = Math.max(0, post.shares + core);
        if (post.shares === 0) s.slots = s.slots.filter((p) => p !== post);
      }
      core = 0;
    }
    if (core > 1e-12 || afterClose.core[o.symbol] !== undefined || s.core[o.symbol] !== undefined) s.core[o.symbol] = core;
    s.cash += -F * P - plannedFlow;
    if (f.kind === "filled" && o.side === "sell" && Math.abs(f.filledQty - o.qty) > 1e-6 * Math.max(1, o.qty)) {
      log.push({ date, text: `${o.symbol}: sold ${f.filledQty} of ${o.qty} planned shares.` });
    }
  }
  return s;
}

// --- simulation ---------------------------------------------------------------------------------

export interface SimBar {
  date: string;
  open: number;
  close: number;
}

export interface SimInput {
  /** Trading sessions to simulate, ascending. */
  calendar: readonly string[];
  /** Bars per stock; must include the session before calendar[0] for the first prices. */
  bars: Record<string, readonly SimBar[]>;
  /** A signals (any dates; only entries inside the calendar with signalDate ≥ calendar[0] count). */
  events: readonly SignalInput[];
  /** The list in force on a date. */
  listFor: (date: string) => readonly string[];
  config: DurableConfig;
}

export interface SimResult {
  dates: string[];
  /** Trading account at each close. */
  account: number[];
  bank: number[];
  /** account + bank. */
  total: number[];
  trades: (BucketTrade & { date: string })[];
  state: DurableState;
}

/** Loop planSession over history with real opens and the config's slippage (r10.ts runF1). */
export function simulate(input: SimInput): SimResult {
  const { calendar: cal, config } = input;
  const idx: Record<string, Map<string, number>> = {};
  for (const [sym, b] of Object.entries(input.bars)) idx[sym] = new Map(b.map((x, i) => [x.date, i]));
  const barOn = (sym: string, d: string) => {
    const i = idx[sym]?.get(d);
    return i === undefined ? null : input.bars[sym][i];
  };
  const lastBefore = (sym: string, d: string) => {
    const b = input.bars[sym];
    let lo = 0, hi = b.length - 1, a = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (b[m].date < d) {
        a = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    return b[a].close;
  };
  const closeOn = (d: string) => (sym: string) => barOn(sym, d)?.close ?? lastBefore(sym, d);
  const openOn = (d: string) => (sym: string) => barOn(sym, d)?.open ?? lastBefore(sym, d);
  const byEntry = new Map<string, SignalInput[]>();
  for (const e of input.events) if (e.signalDate >= cal[0]) byEntry.set(e.entryDate, [...(byEntry.get(e.entryDate) ?? []), e]);

  let state = initialState(config);
  const out: SimResult = { dates: [], account: [], bank: [], total: [], trades: [], state };
  for (let i = 0; i <= cal.length; i++) {
    const session = i > 0 ? cal[i - 1] : null;
    const next = i < cal.length ? cal[i] : null;
    const md: SessionMarketData = {
      session,
      close: session ? closeOn(session) : () => NaN,
      yearEnd: session !== null && next !== null && session.slice(0, 4) !== next.slice(0, 4),
      next,
      open: next ? openOn(next) : () => NaN,
      prevClose: next ? (sym) => lastBefore(sym, next) : () => NaN,
      trades: (sym) => (next ? barOn(sym, next) !== null : false),
      monthStart: next !== null && (i === 0 || cal[i - 1].slice(0, 7) !== next.slice(0, 7)),
      list: next ? input.listFor(next) : [],
      events: next ? byEntry.get(next) ?? [] : [],
      slippage: config.simSlippage,
    };
    const r = planSession(state, md, config);
    if (session) {
      out.dates.push(session);
      out.account.push(r.afterClose.equity);
      out.bank.push(r.afterClose.bank);
      out.total.push(r.afterClose.equity + r.afterClose.bank);
    }
    if (next) for (const t of r.trades) out.trades.push({ ...t, date: next });
    state = r.newState;
  }
  out.state = state;
  return out;
}
