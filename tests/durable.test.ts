// "Durable rotation" bot (rule F1): event parity with the research, strategy parity with R10,
// fills, idempotency, holidays, the paper-only and account guards, and the cron auth.
//
// Fixtures (copied from research/trading-backtests/sweep-rotation/data/):
//   durable-bars.json.gz      packed daily bars: today's 20 (full history) + the other point-in-time
//                             list stocks (from 2023-11)
//   durable-events-a.json     every type-A event of those stocks, 2021-01-01 → 2026-12-04 (r5-events.ts)
//   durable-pit-lists.json    point-in-time durable lists 2024/2025/2026 + today's 20

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { tradingDaysBetween } from "../src/lib/sweep/calendar.ts";
import { unpackBars, type PackedBars } from "../src/lib/sweep/data.ts";
import type { SweepBar } from "../src/lib/sweep/types.ts";
import { MemoryKv } from "../src/lib/store/memoryKv.ts";
import { DURABLE_CONFIG, DURABLE_LIST, durableMode } from "../src/lib/durable/config.ts";
import { durableEvents } from "../src/lib/durable/events.ts";
import { applyFills, initialState, simulate, type DurableState, type PlannedOrder } from "../src/lib/durable/strategy.ts";
import { accountMismatch, clientOrderId, isPaperEndpoint, prepareOrders, type BrokerOrder, type DurableBroker, type OrderRequest } from "../src/lib/durable/alpacaExec.ts";
import { cronAuthorized } from "../src/lib/durable/cronAuth.ts";
import { clampToBroker, RECORD_KEY, runDurable, type RunDeps } from "../src/lib/durable/run.ts";
import type { DurableRecord } from "../src/lib/durable/apiTypes.ts";

const FIX = new URL("./fixtures/", import.meta.url).pathname;
const packed = JSON.parse(gunzipSync(readFileSync(FIX + "durable-bars.json.gz")).toString()) as Record<string, PackedBars>;
const BARS: Record<string, SweepBar[]> = Object.fromEntries(Object.entries(packed).map(([s, p]) => [s, unpackBars(p)]));
const EVENTS = JSON.parse(readFileSync(FIX + "durable-events-a.json", "utf8"));
const PIT = JSON.parse(readFileSync(FIX + "durable-pit-lists.json", "utf8")) as { today20: string[]; years: Record<string, string[]> };
const ACCOUNT = "PA3F7LBCR";

// --- B1.1 events ---------------------------------------------------------------------------------

test("events: every A event of today's 20 stocks, 2021-01-01 → 2026-12-04, matches the research exactly", () => {
  const key = (e: Record<string, unknown>) =>
    ["symbol", "sweepDate", "signalDate", "entryDate", "signalClose", "sweepExtreme", "atr", "riskAtr", "dispRvol"].map((k) => String(e[k])).join("|");
  const ref = EVENTS.filter((e: { symbol: string }) => PIT.today20.includes(e.symbol)).map(key).sort();
  const mine = PIT.today20.flatMap((s) => durableEvents(s, BARS[s], { from: "2021-01-01", to: "2026-12-04" })).map((e) => key(e as unknown as Record<string, unknown>)).sort();
  assert.equal(ref.length, 115);
  assert.deepEqual(mine, ref);
});

test("events: a signal on the last bar is kept, with the next trading day as its entry", () => {
  const ev = EVENTS.find((e: { symbol: string; signalDate: string }) => PIT.today20.includes(e.symbol) && e.signalDate >= "2025-01-01");
  const cut = BARS[ev.symbol].filter((b) => b.date <= ev.signalDate);
  const got = durableEvents(ev.symbol, cut, { from: ev.signalDate, to: ev.signalDate });
  assert.equal(got.length, 1);
  assert.equal(got[0].entryDate, ev.entryDate);
  assert.equal(got[0].riskAtr, ev.riskAtr);
});

test("config: today's 20 durable earners, review date, F1 settings", () => {
  assert.deepEqual([...DURABLE_LIST].sort(), [...PIT.today20].sort());
  assert.equal(DURABLE_CONFIG.listReviewDue, "2027-02-15");
  assert.equal(DURABLE_CONFIG.startCapital, 10_000);
  assert.equal(DURABLE_CONFIG.slots, 5);
  assert.equal(DURABLE_CONFIG.slotPct, 0.2);
  assert.equal(DURABLE_CONFIG.trailPct, 0.2);
  assert.equal(durableMode(undefined), "dry-run");
  assert.equal(durableMode("PAPER"), "paper");
  assert.equal(durableMode("live"), "dry-run");
  assert.equal(durableMode("off"), "off");
});

// --- B1.2 strategy parity ------------------------------------------------------------------------

test("strategy: F1 on the point-in-time lists 2024-01-02 → 2026-12-04 reproduces R10 Q0 and Q1 to the cent", () => {
  const calendar = tradingDaysBetween("2024-01-02", "2026-12-04");
  const run = (withdraw: "none" | "yearly") =>
    simulate({ calendar, bars: BARS, events: EVENTS, listFor: (d) => PIT.years[d.slice(0, 4)], config: { ...DURABLE_CONFIG, withdraw } });
  const q0 = run("none");
  const q1 = run("yearly");
  assert.equal(q0.total.at(-1)!.toFixed(2), "27931.78");
  assert.equal(q1.total.at(-1)!.toFixed(2), "22862.24");
  assert.equal(q1.account.at(-1)!.toFixed(2), "13586.01");
  assert.equal(q1.bank.at(-1)!.toFixed(2), "9276.24");
  assert.equal(q0.dates.length, 735);
});

// --- fills ---------------------------------------------------------------------------------------

test("applyFills: a new position takes the real price; an unfilled order goes back to the old holdings", () => {
  const afterClose: DurableState = { ...initialState({ startCapital: 1000 }), cash: 0, core: { AAA: 10, BBB: 5 }, lastClose: "2026-12-03" };
  // plan: sell 2 AAA core shares (at 100) to buy BBB as a signal for $200 (at 40 → 5 shares)
  const planned: DurableState = {
    ...afterClose,
    core: { AAA: 8, BBB: 5 },
    slots: [{ symbol: "BBB", entryDate: "2026-12-04", fill: 40, shares: 5, maxClose: null }],
    cash: 0,
    lastOpen: "2026-12-04",
  };
  const orders: PlannedOrder[] = [
    { symbol: "AAA", side: "sell", qty: 2, notional: 200, estPrice: 100, reasons: ["fund"] },
    { symbol: "BBB", side: "buy", qty: 5, notional: 200, estPrice: 40, reasons: ["signal"] },
  ];
  const s = applyFills(afterClose, planned, orders, [
    { symbol: "AAA", kind: "filled", filledQty: 2, avgPrice: 101 },
    { symbol: "BBB", kind: "filled", filledQty: 200 / 41, avgPrice: 41 },
  ]);
  assert.equal(s.slots[0].fill, 41);
  assert.ok(Math.abs(s.slots[0].shares - 200 / 41) < 1e-12);
  assert.ok(Math.abs(s.core.BBB - 5) < 1e-12);
  assert.equal(s.core.AAA, 8);
  assert.ok(Math.abs(s.cash - 2) < 1e-9); // sold for 202, bought for 200

  const r = applyFills(afterClose, planned, orders, [
    { symbol: "AAA", kind: "filled", filledQty: 2, avgPrice: 100 },
    { symbol: "BBB", kind: "none", filledQty: 0, avgPrice: 0 },
  ]);
  assert.equal(r.slots.length, 0);
  assert.equal(r.core.BBB, 5);
  assert.ok(Math.abs(r.cash - 200) < 1e-9);
});

test("clampToBroker: the bot never counts more shares than the account holds", () => {
  const s: DurableState = { ...initialState({ startCapital: 1000 }), core: { AAA: 3 }, slots: [{ symbol: "AAA", entryDate: "2026-12-01", fill: 1, shares: 2, maxClose: 1 }] };
  const out = clampToBroker(s, { AAA: 4 }, [], "2026-12-04");
  assert.equal(out.core.AAA, 2); // 1 share too many: taken from the core first
  assert.equal(out.slots[0].shares, 2);
  const out2 = clampToBroker(s, { AAA: 1 }, [], "2026-12-04");
  assert.equal(out2.core.AAA, 0);
  assert.equal(out2.slots[0].shares, 1);
});

test("prepareOrders: sells first, capped at the bot's and the account's shares; under $1 not sent", () => {
  const orders: PlannedOrder[] = [
    { symbol: "BBB", side: "buy", qty: 1, notional: 50.129, estPrice: 50, reasons: ["signal"] },
    { symbol: "AAA", side: "sell", qty: 5, notional: 500, estPrice: 100, reasons: ["trail"] },
    { symbol: "CCC", side: "buy", qty: 0.001, notional: 0.5, estPrice: 500, reasons: ["add"] },
  ];
  const p = prepareOrders("2026-12-04", orders, { AAA: 5 }, { AAA: 3 });
  assert.equal(p[0].sub.symbol, "AAA");
  assert.equal(p[0].req?.qty, 3);
  assert.equal(p[1].req?.notional, 50.12);
  assert.equal(p[2].req, null);
  assert.equal(p[0].sub.clientOrderId, "dr-2026-12-04-AAA-sell");
  assert.equal(clientOrderId("2026-12-04", "BBB", "buy"), "dr-2026-12-04-BBB-buy");
});

// --- guards --------------------------------------------------------------------------------------

test("paper-only guard: only https://paper-api.alpaca.markets passes", () => {
  assert.equal(isPaperEndpoint("https://paper-api.alpaca.markets"), true);
  assert.equal(isPaperEndpoint("https://paper-api.alpaca.markets/"), true);
  assert.equal(isPaperEndpoint("https://api.alpaca.markets"), false);
  assert.equal(isPaperEndpoint("http://paper-api.alpaca.markets"), false);
  assert.equal(isPaperEndpoint("https://paper-api.alpaca.markets.evil.com"), false);
  assert.equal(isPaperEndpoint("not a url"), false);
});

test("account guard: the account number must equal DURABLE_ALPACA_ACCOUNT; a missing env var refuses", () => {
  assert.equal(accountMismatch(ACCOUNT, ACCOUNT), null);
  assert.equal(accountMismatch(ACCOUNT, ` ${ACCOUNT} `), null);
  assert.match(accountMismatch("PA999", ACCOUNT)!, /not the bot's account/);
  assert.match(accountMismatch(ACCOUNT, undefined)!, /DURABLE_ALPACA_ACCOUNT is not set/);
  assert.match(accountMismatch(ACCOUNT, "")!, /not set/);
  assert.match(accountMismatch("", ACCOUNT)!, /unknown/);
});

test("cron auth: only `Bearer ${CRON_SECRET}` passes; no secret refuses everything", () => {
  const secret = "s3cret-s3cret-s3cret-42";
  assert.equal(cronAuthorized(`Bearer ${secret}`, secret), true);
  assert.equal(cronAuthorized(`Bearer ${secret}x`, secret), false);
  assert.equal(cronAuthorized(secret, secret), false);
  assert.equal(cronAuthorized(null, secret), false);
  assert.equal(cronAuthorized("Bearer ", ""), false);
  assert.equal(cronAuthorized("Bearer undefined", undefined), false);
  assert.equal(cronAuthorized("Bearer short", "short"), false); // a secret under 16 characters is refused
});

// --- run (B1.3) ----------------------------------------------------------------------------------

/** A fake paper account: fills market orders at the open of `fillDate` (+0.1%). */
function fakeBroker(opts: { account?: string; fillDate?: string; status?: string } = {}) {
  const sent: OrderRequest[] = [];
  const orders = new Map<string, BrokerOrder>();
  const positions = new Map<string, number>();
  let accountReads = 0;
  const broker: DurableBroker = {
    baseUrl: "https://paper-api.alpaca.markets",
    async getAccount() {
      accountReads++;
      return { accountNumber: opts.account ?? ACCOUNT, cash: 10_000, equity: 10_000 };
    },
    async getPositions() {
      return [...positions].map(([symbol, qty]) => ({ symbol, qty }));
    },
    async getOrderByClientId(id) {
      const o = orders.get(id);
      if (!o) return null;
      if (opts.fillDate && o.status === "accepted" && !opts.status) {
        const bar = BARS[o.symbol].find((b) => b.date === opts.fillDate)!;
        const px = bar.open * (o.side === "buy" ? 1.001 : 0.999);
        const req = sent.find((r) => r.clientOrderId === id)!;
        const qty = req.qty ?? (req.notional as number) / px;
        o.status = "filled";
        o.filledQty = qty;
        o.avgPrice = px;
        positions.set(o.symbol, (positions.get(o.symbol) ?? 0) + (o.side === "buy" ? qty : -qty));
      }
      return o;
    },
    async submitOrder(req) {
      if (orders.has(req.clientOrderId)) throw new Error("client_order_id must be unique");
      sent.push(req);
      const o: BrokerOrder = { id: `o${sent.length}`, clientOrderId: req.clientOrderId, symbol: req.symbol, side: req.side, status: opts.status ?? "accepted", filledQty: 0, avgPrice: 0 };
      orders.set(req.clientOrderId, o);
      return o;
    },
  };
  return { broker, sent, orders, positions, accountReads: () => accountReads, setFillDate: (d: string) => (opts.fillDate = d), setStatus: (s?: string) => (opts.status = s) };
}

function deps(kv: MemoryKv, broker: DurableBroker | null, over: Partial<RunDeps> = {}): RunDeps & { built: () => number } {
  let built = 0;
  return {
    kv,
    tradingBaseUrl: "https://paper-api.alpaca.markets",
    expectedAccount: ACCOUNT,
    broker: () => {
      built++;
      if (!broker) throw new Error("no broker in this test");
      return broker;
    },
    loadBars: async (symbols, now) => {
      const { lastCompletedSession } = await import("../src/lib/sweep/calendar.ts");
      const s = lastCompletedSession(now);
      return Object.fromEntries(symbols.map((sym) => [sym, BARS[sym] ? BARS[sym].filter((b) => b.date <= s) : null]));
    },
    built: () => built,
    ...over,
  };
}

const AFTER_CLOSE = (date: string) => new Date(`${date}T22:30:00Z`);

test("run: test mode plans the initial core from an empty account, sends nothing, and is idempotent per session", async () => {
  const kv = new MemoryKv({ persistent: true });
  const d = deps(kv, null);
  const out = await runDurable({ now: AFTER_CLOSE("2026-12-04"), mode: "dry-run", deps: d });
  assert.equal(out.status, "planned");
  assert.equal(out.session, "2026-12-04");
  assert.equal(d.built(), 0); // no broker in test mode
  const snap = out.snapshot!;
  assert.equal(snap.nextSession, "2026-12-07");
  const buys = snap.orders.filter((o) => o.side === "buy");
  assert.equal(snap.orders.length, buys.length);
  const total = buys.reduce((a, o) => a + o.notional, 0);
  assert.ok(Math.abs(total - 10_000) < 1e-6, `buys ${total}`);
  assert.ok(snap.submitted.every((s) => s.result === "dry-run"));

  const again = await runDurable({ now: new Date("2026-12-05T01:00:00Z"), mode: "dry-run", deps: d });
  assert.equal(again.status, "skipped");
  assert.match(again.message, /already done/);
});

test("run: weekends and NYSE holidays are skipped; mode off does nothing", async () => {
  const kv = new MemoryKv({ persistent: true });
  const d = deps(kv, null);
  const xmas = await runDurable({ now: AFTER_CLOSE("2026-12-25"), mode: "paper", deps: d });
  assert.equal(xmas.status, "skipped");
  assert.match(xmas.message, /Christmas/);
  const sat = await runDurable({ now: AFTER_CLOSE("2026-12-05"), mode: "dry-run", deps: d });
  assert.equal(sat.status, "skipped");
  const off = await runDurable({ now: AFTER_CLOSE("2026-12-04"), mode: "off", deps: d });
  assert.equal(off.status, "off");
  assert.equal(d.built(), 0);
  assert.equal(await kv.get(RECORD_KEY("dry-run")), null);
});

test("run: paper mode refuses a non-paper trading URL before it builds a broker", async () => {
  const kv = new MemoryKv({ persistent: true });
  const fb = fakeBroker();
  const d = deps(kv, fb.broker, { tradingBaseUrl: "https://api.alpaca.markets" });
  const out = await runDurable({ now: AFTER_CLOSE("2026-12-04"), mode: "paper", deps: d });
  assert.equal(out.status, "refused");
  assert.equal(out.http, 500);
  assert.equal(d.built(), 0);
  assert.equal(fb.sent.length, 0);
});

test("run: paper mode refuses the wrong account, or a missing DURABLE_ALPACA_ACCOUNT, and sends nothing", async () => {
  for (const [acct, expected] of [["PA0THER", ACCOUNT], [ACCOUNT, undefined]] as const) {
    const kv = new MemoryKv({ persistent: true });
    const fb = fakeBroker({ account: acct });
    const out = await runDurable({ now: AFTER_CLOSE("2026-12-04"), mode: "paper", deps: deps(kv, fb.broker, { expectedAccount: expected }) });
    assert.equal(out.status, "refused");
    assert.equal(fb.sent.length, 0);
    assert.equal(await kv.get(RECORD_KEY("paper")), null);
    const check = await kv.get<{ ok: boolean; accountNumber: string }>("durable:v1:account");
    assert.equal(check?.ok, false);
    assert.equal(check?.accountNumber, acct);
  }
});

test("run: paper mode buys the core from an empty account, waits for open orders, then applies the real fills", async () => {
  const kv = new MemoryKv({ persistent: true });
  const fb = fakeBroker();
  const d = deps(kv, fb.broker);
  const first = await runDurable({ now: AFTER_CLOSE("2026-12-03"), mode: "paper", deps: d });
  assert.equal(first.status, "planned");
  assert.equal(first.accountNumber, ACCOUNT);
  assert.equal(fb.sent.length, 20);
  assert.ok(fb.sent.every((r) => r.side === "buy" && r.notional !== undefined && r.clientOrderId.startsWith("dr-2026-12-03-")));
  assert.ok(fb.sent.reduce((a, r) => a + (r.notional as number), 0) <= 10_000);

  // The cron fires again before the fills are final: wait, change nothing.
  const early = await runDurable({ now: AFTER_CLOSE("2026-12-04"), mode: "paper", deps: d });
  assert.equal(early.status, "waiting");
  const rec0 = await kv.get<DurableRecord>(RECORD_KEY("paper"));
  assert.equal(rec0!.pending!.decidedOn, "2026-12-03");

  // The orders filled at the Dec 4 open.
  fb.setFillDate("2026-12-04");
  const second = await runDurable({ now: AFTER_CLOSE("2026-12-04"), mode: "paper", deps: d });
  assert.equal(second.status, "planned");
  const rec = await kv.get<DurableRecord>(RECORD_KEY("paper"));
  const st = rec!.state;
  assert.equal(st.lastClose, "2026-12-04");
  for (const [sym, qty] of fb.positions) {
    const bot = (st.core[sym] ?? 0) + st.slots.filter((p) => p.symbol === sym).reduce((a, p) => a + p.shares, 0);
    assert.ok(Math.abs(bot - qty) < 1e-9, `${sym}: bot ${bot} vs account ${qty}`);
  }
  // cash = 10,000 − the real cost of the buys
  const spent = [...fb.orders.values()].filter((o) => o.status === "filled").reduce((a, o) => a + o.filledQty * o.avgPrice, 0);
  assert.ok(Math.abs(st.cash - (10_000 - spent)) < 1e-6);
  // a second call for the same session does nothing
  const sent = fb.sent.length;
  const again = await runDurable({ now: AFTER_CLOSE("2026-12-04"), mode: "paper", deps: d });
  assert.equal(again.status, "skipped");
  assert.equal(fb.sent.length, sent);
});

test("run: a re-sent order id is kept, not sent twice", async () => {
  const kv = new MemoryKv({ persistent: true });
  const fb = fakeBroker();
  await runDurable({ now: AFTER_CLOSE("2026-12-04"), mode: "paper", deps: deps(kv, fb.broker) });
  const n = fb.sent.length;
  // the record is lost (crash before the save): the same plan is sent again
  await kv.del(RECORD_KEY("paper"));
  const out = await runDurable({ now: AFTER_CLOSE("2026-12-04"), mode: "paper", deps: deps(kv, fb.broker) });
  assert.equal(out.status, "planned", out.message);
  assert.equal(fb.sent.length, n);
  assert.ok(out.snapshot!.submitted.every((s) => s.result === "kept"));
});
