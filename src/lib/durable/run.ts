// One daily run of the "Durable rotation" bot (called by the Vercel Cron route after the close).
//
//   1. mode "off" → nothing. A weekend or NYSE holiday → skipped.
//   2. paper mode trades only when the trading base URL is the Alpaca paper endpoint.
//   3. idempotent: runs only when the last completed session is newer than the last processed one.
//   4. read back the last plan's orders: paper = the real Alpaca fills (an order still open → stop
//      and try again later); test mode = filled at the real open of that session, from the bars.
//   5. paper: if the account holds fewer shares of a stock than the bot thinks, the bot's count
//      goes down to the account's (positions the bot did not open are never sold).
//   6. close steps for any missed session, then planSession for the last completed session, with
//      the A signals of that session; the orders are for the next open.
//   7. paper: send the orders (sells first). Save the record (state + plan + snapshot) and the run.
//
// Separate KV records per mode, so a test-mode history never becomes the paper account's.
//
// Relative imports with `.ts` extensions and no `next/*` imports: runs under `node --test`.

import type { Kv } from "../store/kv.ts";
import { easternParts, holidayName, isTradingDay, lastCompletedSession, nextTradingDay, previousTradingDay, tradingDaysBetween } from "../sweep/calendar.ts";
import type { SweepBar } from "../sweep/types.ts";
import { accountMismatch, collectFills, isPaperEndpoint, prepareOrders, submitOrders, type DurableBroker, type SubmittedOrder } from "./alpacaExec.ts";
import type { DurableRecord, DurableRunEntry, DurableSignalRow, DurableSnapshot, PendingPlan, RunStatus } from "./apiTypes.ts";
import { DURABLE_CONFIG, type DurableConfig, type DurableMode } from "./config.ts";
import { durableEvents, type DurableEvent } from "./events.ts";
import {
  applyFills,
  closeStep,
  initialState,
  planSession,
  type DurableState,
  type FillReport,
  type PlanLogEntry,
  type SessionMarketData,
} from "./strategy.ts";

export const RECORD_KEY = (mode: "dry-run" | "paper") => `durable:v1:record:${mode}`;
export const RUNS_KEY = "durable:v1:runs";
export const LOCK_KEY = "durable:v1:lock";
export const ACCOUNT_KEY = "durable:v1:account";
const MAX_RUNS = 120;

export interface RunDeps {
  kv: Kv;
  /** Completed-session daily bars per stock (null = the data did not load or failed its checks). */
  loadBars: (symbols: string[], now: Date) => Promise<Record<string, SweepBar[] | null>>;
  /** The trading base URL that paper mode would use. */
  tradingBaseUrl: string;
  /** Builds the Alpaca client (paper mode only). */
  broker: () => DurableBroker;
  /** DURABLE_ALPACA_ACCOUNT: the only account number paper mode may trade. */
  expectedAccount: string | undefined;
}

export interface RunOptions {
  now: Date;
  mode: DurableMode;
  config?: DurableConfig;
  deps: RunDeps;
  /** Do not write to the KV (local checks). */
  noSave?: boolean;
}

export interface RunOutcome {
  status: RunStatus;
  message: string;
  session: string | null;
  snapshot: DurableSnapshot | null;
  /** The Alpaca account number seen by this run (paper mode). */
  accountNumber?: string | null;
  /** HTTP status for the cron route. */
  http: number;
}

/** Last close on or before `date` (bars ascending). */
function closeOnOrBefore(bars: readonly SweepBar[], date: string): number {
  let lo = 0, hi = bars.length - 1, a = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (bars[m].date <= date) {
      a = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return a >= 0 ? bars[a].close : NaN;
}

const heldShares = (s: DurableState): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const [sym, sh] of Object.entries(s.core)) out[sym] = (out[sym] ?? 0) + sh;
  for (const p of s.slots) out[p.symbol] = (out[p.symbol] ?? 0) + p.shares;
  return out;
};

/** Paper: cut the bot's count of a stock down to what the account really holds (core first). */
export function clampToBroker(state: DurableState, broker: Record<string, number>, log: PlanLogEntry[], date: string): DurableState {
  const s = { ...state, core: { ...state.core }, slots: state.slots.map((p) => ({ ...p })) };
  for (const [sym, bot] of Object.entries(heldShares(s))) {
    const have = broker[sym] ?? 0;
    let over = bot - have;
    if (over <= 1e-6) continue;
    log.push({ date, text: `${sym}: the account holds ${have} shares, the bot counted ${bot}. The bot now uses ${have}.` });
    const c = s.core[sym] ?? 0;
    const fromCore = Math.min(c, over);
    if (s.core[sym] !== undefined) s.core[sym] = c - fromCore;
    over -= fromCore;
    for (const p of s.slots) if (p.symbol === sym && over > 0) {
      const cut = Math.min(p.shares, over);
      p.shares -= cut;
      over -= cut;
    }
    s.slots = s.slots.filter((p) => p.shares > 1e-9);
  }
  return s;
}

async function saveRun(kv: Kv, entry: DurableRunEntry): Promise<void> {
  const runs = (await kv.get<DurableRunEntry[]>(RUNS_KEY)) ?? [];
  runs.push(entry);
  await kv.set(RUNS_KEY, runs.slice(-MAX_RUNS));
}

export async function runDurable(opts: RunOptions): Promise<RunOutcome> {
  const config = opts.config ?? DURABLE_CONFIG;
  const { kv } = opts.deps;
  const at = opts.now.toISOString();
  const finish = async (status: RunStatus, message: string, session: string | null, http: number, snapshot: DurableSnapshot | null = null, orders = 0, equity: number | null = null): Promise<RunOutcome> => {
    if (!opts.noSave) {
      try {
        await saveRun(kv, { at, mode: opts.mode, session, status, message, orders, equity });
      } catch {
        /* the run log is best effort */
      }
    }
    return { status, message, session, snapshot, http };
  };

  if (opts.mode === "off") return finish("off", "The bot is off (DURABLE_BOT_MODE=off).", null, 200);
  const mode = opts.mode;
  const today = easternParts(opts.now).date;
  if (!isTradingDay(today)) {
    const why = holidayName(today) ?? "a weekend";
    return finish("skipped", `The market is closed today (${why}).`, null, 200);
  }
  if (mode === "paper" && !isPaperEndpoint(opts.deps.tradingBaseUrl)) {
    return finish("refused", "Paper mode refuses to trade: the Alpaca trading URL is not the paper endpoint.", null, 500);
  }
  if (mode === "paper" && !kv.isPersistent()) {
    return finish("refused", "Paper mode refuses to trade: the KV store is not persistent, so the bot would forget its positions.", null, 500);
  }
  // The account guard, before anything is read, planned or sent.
  let broker: DurableBroker | null = null;
  let accountNumber: string | null = null;
  let accountCash: number | null = null;
  if (mode === "paper") {
    let why: string | null;
    try {
      broker = opts.deps.broker();
      const acct = await broker.getAccount();
      accountNumber = acct.accountNumber || null;
      accountCash = acct.cash;
      why = accountMismatch(accountNumber, opts.deps.expectedAccount);
    } catch (err) {
      why = `The Alpaca account could not be read (${err instanceof Error ? err.message.slice(0, 120) : "error"}).`;
    }
    if (!opts.noSave) await kv.set(ACCOUNT_KEY, { accountNumber, expected: opts.deps.expectedAccount?.trim() || null, at, ok: why === null }).catch(() => undefined);
    if (why) {
      console.error("[durable] refused:", why);
      return { ...(await finish("refused", `Paper mode refuses to trade: ${why}`, null, 500)), accountNumber };
    }
  }
  const session = lastCompletedSession(opts.now);

  // One run at a time (a re-sent cron call must not race the first one).
  if (!opts.noSave) {
    const got = await kv.set(LOCK_KEY, at, { nx: true, exSeconds: 300 });
    if (!got) return { status: "skipped", message: "Another run is in progress.", session, snapshot: null, http: 409 };
  }
  try {
    const key = RECORD_KEY(mode);
    const record = (await kv.get<DurableRecord>(key)) ?? null;
    let state: DurableState = record?.state ?? initialState(config);
    const pending: PendingPlan | null = record?.pending ?? null;
    const lastDone = pending?.decidedOn ?? state.lastClose;
    if (lastDone && session <= lastDone) {
      return await finish("skipped", `The session of ${session} is already done.`, session, 200, null, 0, state.equity);
    }

    const symbols = [
      ...new Set([
        ...config.list,
        ...state.slots.map((p) => p.symbol),
        ...Object.keys(state.core),
        ...(pending ? pending.orders.map((o) => o.symbol) : []),
        ...(pending ? pending.planned.slots.map((p) => p.symbol) : []),
        ...(pending ? Object.keys(pending.planned.core) : []),
      ]),
    ].sort();
    const bars = await opts.deps.loadBars(symbols, opts.now);
    const missing = symbols.filter((s) => {
      const b = bars[s];
      return !b || b.length === 0 || b[b.length - 1].date !== session;
    });
    if (missing.length) {
      return await finish("error", `No price data for ${session}: ${missing.join(", ")}. Nothing was traded.`, session, 503, null, 0, state.equity);
    }
    const log: PlanLogEntry[] = [];

    // 4. the last plan's fills
    if (pending) {
      let fills: FillReport[];
      if (mode === "paper") {
        const got = await collectFills(broker as DurableBroker, pending.submitted);
        if (!got) return await finish("waiting", "An order of the last plan is still open. The run will try again later.", session, 200, null, 0, state.equity);
        fills = got.fills;
      } else {
        fills = pending.submitted.map((sub) => {
          if (sub.result !== "dry-run") return { symbol: sub.symbol, kind: sub.result === "skipped" ? "internal" : "none", filledQty: 0, avgPrice: 0 } as FillReport;
          const bar = bars[sub.symbol]!.find((b) => b.date === pending.forSession);
          if (!bar) return { symbol: sub.symbol, kind: "none", filledQty: 0, avgPrice: 0 } as FillReport;
          const qty = sub.side === "sell" ? (sub.qty as number) : (sub.notional as number) / bar.open;
          return { symbol: sub.symbol, kind: "filled", filledQty: qty, avgPrice: bar.open } as FillReport;
        });
      }
      state = applyFills(pending.afterClose, pending.planned, pending.orders, fills, log, pending.forSession);
    }

    // 5. paper: the account is the truth for share counts
    let brokerShares: Record<string, number> | null = null;
    if (mode === "paper") {
      brokerShares = {};
      for (const p of await (broker as DurableBroker).getPositions()) brokerShares[p.symbol] = p.qty;
      state = clampToBroker(state, brokerShares, log, session);
      if (!state.lastClose && !pending && accountCash !== null && accountCash < config.startCapital) {
        log.push({ date: session, text: `The account has ${accountCash.toFixed(2)} in cash, less than the start amount ${config.startCapital}. Some buys can fail.` });
      }
    }

    // 6. close steps for missed sessions, then the plan
    const close = (d: string) => (sym: string) => closeOnOrBefore(bars[sym] ?? [], d);
    const yearEnd = (d: string) => nextTradingDay(d).slice(0, 4) !== d.slice(0, 4);
    const from = state.lastClose ? nextTradingDay(state.lastClose) : session;
    const days = tradingDaysBetween(from, session);
    for (const d of days.slice(0, -1)) {
      log.push({ date: d, text: "This session was missed: only its close is applied (no trades)." });
      state = closeStep(state, d, close(d), yearEnd(d), config, log);
    }
    const events: DurableEvent[] = [];
    for (const sym of config.list) events.push(...durableEvents(sym, bars[sym]!, { from: session, to: session }));
    const next = nextTradingDay(session);
    const md: SessionMarketData = {
      session,
      close: close(session),
      yearEnd: yearEnd(session),
      next,
      // Live estimate: the orders are market orders; the real fills are applied on the next run.
      open: close(session),
      prevClose: close(session),
      trades: (sym) => (bars[sym]?.length ?? 0) > 0 && bars[sym]![bars[sym]!.length - 1].date === session,
      monthStart: previousTradingDay(next).slice(0, 7) !== next.slice(0, 7),
      list: config.list,
      events,
      slippage: 0,
    };
    const plan = planSession(state, md, config);
    log.push(...plan.log);

    // 7. orders
    const prepared = prepareOrders(session, plan.orders, heldShares(plan.afterClose), brokerShares);
    let submitted: SubmittedOrder[];
    if (mode === "paper") submitted = await submitOrders(broker as DurableBroker, prepared);
    else submitted = prepared.map(({ sub, req }) => (req ? { ...sub, result: "dry-run" as const } : sub));

    const snapshot = buildSnapshot(plan.afterClose, plan.newState, session, next, close(session), events, plan, submitted, log, config);
    const newRecord: DurableRecord = {
      v: 1,
      mode,
      state: plan.afterClose,
      pending: { decidedOn: session, forSession: next, afterClose: plan.afterClose, planned: plan.newState, orders: plan.orders, trades: plan.trades, submitted },
      snapshot,
      accountNumber,
      updatedAt: at,
    };
    if (!opts.noSave) await kv.set(key, newRecord);
    const errors = submitted.filter((s) => s.result === "error").length;
    const sent = submitted.filter((s) => s.result === "sent" || s.result === "kept" || s.result === "dry-run").length;
    const msg =
      mode === "paper"
        ? `Planned ${plan.orders.length} orders for ${next}; sent ${sent}${errors ? `, ${errors} refused` : ""}.`
        : `Test mode: planned ${plan.orders.length} orders for ${next}. Nothing was sent.`;
    return { ...(await finish(errors ? "error" : "planned", msg, session, 200, snapshot, plan.orders.length, plan.afterClose.equity)), accountNumber };
  } finally {
    if (!opts.noSave) await kv.del(LOCK_KEY).catch(() => undefined);
  }
}

function buildSnapshot(
  afterClose: DurableState,
  planned: DurableState,
  session: string,
  next: string,
  close: (sym: string) => number,
  events: DurableEvent[],
  plan: ReturnType<typeof planSession>,
  submitted: SubmittedOrder[],
  log: PlanLogEntry[],
  config: DurableConfig
): DurableSnapshot {
  const hits = new Set(afterClose.trailHits);
  const positions = afterClose.slots.map((p) => {
    const c = close(p.symbol);
    const maxClose = p.maxClose ?? c;
    const stop = (1 - config.trailPct) * maxClose;
    return { symbol: p.symbol, entryDate: p.entryDate, fill: p.fill, shares: p.shares, close: c, value: p.shares * c, gain: c / p.fill - 1, maxClose, stop, toStop: c / stop - 1, stopHit: hits.has(p.symbol) };
  });
  const core = Object.entries(afterClose.core)
    .filter(([, sh]) => sh > 1e-9)
    .map(([symbol, shares]) => ({ symbol, shares, close: close(symbol), value: shares * close(symbol) }))
    .sort((a, b) => b.value - a.value);
  const bought = new Set(plan.trades.filter((t) => t.bucket === "slot" && t.side === "buy").map((t) => t.symbol));
  const signals: DurableSignalRow[] = events.map((e) => ({
    symbol: e.symbol,
    signalDate: e.signalDate,
    entryDate: e.entryDate,
    riskAtr: e.riskAtr,
    dispRvol: e.dispRvol,
    action: bought.has(e.symbol)
      ? "buy"
      : afterClose.slots.some((p) => p.symbol === e.symbol) && !hits.has(e.symbol)
        ? "held"
        : planned.slots.length >= config.slots
          ? "full"
          : "no-money",
  }));
  return {
    session,
    nextSession: next,
    cash: afterClose.cash,
    equity: afterClose.equity,
    bank: afterClose.bank,
    pendingWithdrawal: afterClose.pendingWithdrawal,
    positions,
    core,
    signals,
    orders: plan.orders,
    submitted,
    log: log.slice(-60),
  };
}
