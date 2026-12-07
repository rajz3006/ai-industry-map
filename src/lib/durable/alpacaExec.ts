// Alpaca execution for the "Durable rotation" bot — PAPER ACCOUNT ONLY.
//
//   - Orders: one market DAY order per stock (the net of the plan's bucket trades), sent after
//     the close, so Alpaca queues it for the next open. Buys by dollars (notional), sells by share
//     count; fractional shares. Sells are sent before buys.
//   - client_order_id = "dr-<decision session>-<symbol>-<side>": a re-run cannot send an order
//     twice (Alpaca refuses a used id; the bot then reads the order that is already there).
//   - Positions the bot did not open are never touched: a sell never asks for more shares than
//     the bot holds, nor more than the account holds.
//   - The next run reads each order back and turns it into a FillReport (strategy.applyFills).
//   - Keys come from ALPACA_API_KEY / ALPACA_SECRET_KEY and are never logged or returned.
//
// Relative imports with `.ts` extensions and no `next/*` imports: runs under `node --test`.

import { AlpacaError, getAlpacaCreds } from "../alpaca.ts";
import { getAlpacaTradingBaseUrl } from "../alpacaTrading.ts";
import type { FillReport, PlannedOrder } from "./strategy.ts";

export const PAPER_HOST = "paper-api.alpaca.markets";

/** True only for https://paper-api.alpaca.markets (any path / trailing slash). */
export function isPaperEndpoint(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.host.toLowerCase() === PAPER_HOST;
  } catch {
    return false;
  }
}

/**
 * The account guard: paper trading only when the account's number equals DURABLE_ALPACA_ACCOUNT.
 * Returns null when it matches, else the reason to refuse. A missing env var always refuses.
 */
export function accountMismatch(actual: string | null | undefined, expected: string | undefined): string | null {
  const want = expected?.trim();
  if (!want) return "DURABLE_ALPACA_ACCOUNT is not set, so the bot cannot check which account it trades.";
  if (!actual || actual.trim() !== want) return `The Alpaca account is ${actual || "unknown"}, not the bot's account ${want}.`;
  return null;
}

/** Smallest order Alpaca accepts for fractional / notional orders. */
export const MIN_ORDER_DOLLARS = 1;

export interface BrokerOrder {
  id: string;
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  status: string;
  filledQty: number;
  avgPrice: number;
}

export interface OrderRequest {
  symbol: string;
  side: "buy" | "sell";
  qty?: number;
  notional?: number;
  clientOrderId: string;
}

/** The trading calls the bot needs; a fake implements it in tests. */
export interface DurableBroker {
  baseUrl: string;
  getPositions(): Promise<{ symbol: string; qty: number }[]>;
  getAccount(): Promise<{ accountNumber: string; cash: number; equity: number }>;
  getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | null>;
  submitOrder(req: OrderRequest): Promise<BrokerOrder>;
}

/** Order statuses after which nothing more will fill. */
const FINAL = new Set(["filled", "canceled", "expired", "rejected", "done_for_day", "stopped", "suspended", "replaced"]);
export const isFinalStatus = (status: string) => FINAL.has(status);

interface RawOrder {
  id?: string;
  client_order_id?: string;
  symbol?: string;
  side?: string;
  status?: string;
  filled_qty?: string | null;
  filled_avg_price?: string | null;
}

function toOrder(o: RawOrder): BrokerOrder {
  return {
    id: o.id ?? "",
    clientOrderId: o.client_order_id ?? "",
    symbol: o.symbol ?? "",
    side: o.side === "sell" ? "sell" : "buy",
    status: o.status ?? "unknown",
    filledQty: parseFloat(o.filled_qty ?? "0") || 0,
    avgPrice: parseFloat(o.filled_avg_price ?? "0") || 0,
  };
}

/** The real Alpaca client. Refuses to exist for anything but the paper endpoint. */
export function createAlpacaBroker(baseUrl = getAlpacaTradingBaseUrl()): DurableBroker {
  if (!isPaperEndpoint(baseUrl)) throw new AlpacaError("The durable bot trades only on the Alpaca paper endpoint.");
  const base = baseUrl.replace(/\/+$/, "");
  const headers = (json = false): Record<string, string> => {
    const c = getAlpacaCreds();
    if (!c) throw new AlpacaError("ALPACA_API_KEY/ALPACA_SECRET_KEY are not configured on the server.");
    const h: Record<string, string> = { "APCA-API-KEY-ID": c.key, "APCA-API-SECRET-KEY": c.secret };
    if (json) h["Content-Type"] = "application/json";
    return h;
  };
  const get = async <T>(path: string, allow404 = false): Promise<T | null> => {
    const res = await fetch(`${base}${path}`, { headers: headers(), cache: "no-store" });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new AlpacaError(`Alpaca request failed (${res.status}) for ${path.split("?")[0]}`, res.status);
    return (await res.json()) as T;
  };
  return {
    baseUrl,
    async getPositions() {
      const data = (await get<{ symbol?: string; qty?: string }[]>("/v2/positions")) ?? [];
      return (Array.isArray(data) ? data : []).map((p) => ({ symbol: p.symbol ?? "", qty: parseFloat(p.qty ?? "0") || 0 }));
    },
    async getAccount() {
      const a = (await get<{ account_number?: string; cash?: string; equity?: string }>("/v2/account")) ?? {};
      return { accountNumber: a.account_number ?? "", cash: parseFloat(a.cash ?? "0") || 0, equity: parseFloat(a.equity ?? "0") || 0 };
    },
    async getOrderByClientId(id) {
      const o = await get<RawOrder>(`/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(id)}`, true);
      return o ? toOrder(o) : null;
    },
    async submitOrder(req) {
      const body: Record<string, unknown> = {
        symbol: req.symbol,
        side: req.side,
        type: "market",
        time_in_force: "day",
        client_order_id: req.clientOrderId,
      };
      if (req.notional !== undefined) body.notional = req.notional.toFixed(2);
      else body.qty = String(req.qty);
      const res = await fetch(`${base}/v2/orders`, { method: "POST", headers: headers(true), body: JSON.stringify(body), cache: "no-store" });
      if (!res.ok) {
        // Alpaca's refusal text (buying power, symbol not fractionable …) — no keys in it.
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        throw new AlpacaError(`Alpaca order refused (${res.status})${detail ? `: ${detail}` : ""}`, res.status);
      }
      return toOrder((await res.json()) as RawOrder);
    },
  };
}

export interface SubmittedOrder {
  symbol: string;
  side: "buy" | "sell";
  clientOrderId: string;
  qty: number | null;
  notional: number | null;
  /**
   * "sent"; "kept" (already there from an earlier try); "skipped" (under $1 or nothing to sell);
   * "error" (refused); "dry-run" (test mode: not sent, filled at the real open on the next run).
   */
  result: "sent" | "kept" | "skipped" | "error" | "dry-run";
  orderId: string | null;
  note: string | null;
}

export const clientOrderId = (session: string, symbol: string, side: "buy" | "sell") => `dr-${session}-${symbol}-${side}`;

const floorTo = (v: number, digits: number) => Math.floor(v * 10 ** digits) / 10 ** digits;

/**
 * Size the plan's orders for Alpaca (sells first). `botShares` = the shares the bot holds per stock
 * before the open; `brokerShares` = what the account holds (null in test mode). A sell asks for at
 * most the smaller of the two. Orders under $1 are not sent ("skipped").
 */
export function prepareOrders(
  session: string,
  orders: readonly PlannedOrder[],
  botShares: Record<string, number>,
  brokerShares: Record<string, number> | null
): { sub: SubmittedOrder; req: OrderRequest | null }[] {
  const out: { sub: SubmittedOrder; req: OrderRequest | null }[] = [];
  const sorted = [...orders.filter((o) => o.side === "sell"), ...orders.filter((o) => o.side === "buy")];
  for (const o of sorted) {
    const id = clientOrderId(session, o.symbol, o.side);
    const sub: SubmittedOrder = { symbol: o.symbol, side: o.side, clientOrderId: id, qty: null, notional: null, result: "skipped", orderId: null, note: null };
    if (o.side === "sell") {
      const cap = Math.min(o.qty, botShares[o.symbol] ?? 0, brokerShares ? brokerShares[o.symbol] ?? 0 : Infinity);
      const qty = floorTo(cap, 9);
      if (cap < o.qty - 1e-9) sub.note = `The plan sells ${o.qty}; the bot or the account holds only ${cap}.`;
      if (!(qty > 0) || qty * o.estPrice < MIN_ORDER_DOLLARS) {
        out.push({ sub: { ...sub, note: sub.note ?? "Under $1: not sent." }, req: null });
        continue;
      }
      out.push({ sub: { ...sub, qty }, req: { symbol: o.symbol, side: "sell", qty, clientOrderId: id } });
    } else {
      const notional = floorTo(o.notional, 2);
      if (notional < MIN_ORDER_DOLLARS) {
        out.push({ sub: { ...sub, note: "Under $1: not sent." }, req: null });
        continue;
      }
      out.push({ sub: { ...sub, notional }, req: { symbol: o.symbol, side: "buy", notional, clientOrderId: id } });
    }
  }
  return out;
}

/** Send prepared orders in order (sells first). */
export async function submitOrders(broker: DurableBroker, prepared: ReturnType<typeof prepareOrders>): Promise<SubmittedOrder[]> {
  const out: SubmittedOrder[] = [];
  for (const { sub, req } of prepared) {
    if (!req) {
      out.push(sub);
      continue;
    }
    try {
      const got = await broker.submitOrder(req);
      out.push({ ...sub, result: "sent", orderId: got.id });
    } catch (err) {
      // A re-run after a crash: the id is taken, so read the order that is already there.
      const existing = await broker.getOrderByClientId(req.clientOrderId).catch(() => null);
      if (existing) out.push({ ...sub, result: "kept", orderId: existing.id });
      else out.push({ ...sub, result: "error", note: err instanceof Error ? err.message.slice(0, 300) : "Order refused." });
    }
  }
  return out;
}

/**
 * Read back the orders of the last plan. Returns null when an order is still open (the fills are
 * not final yet: try again later). Orders under $1 that were not sent come back as "internal"; refused ones as "none".
 */
export async function collectFills(broker: DurableBroker, submitted: readonly SubmittedOrder[]): Promise<{ fills: FillReport[]; orders: BrokerOrder[] } | null> {
  const fills: FillReport[] = [];
  const orders: BrokerOrder[] = [];
  for (const s of submitted) {
    if (s.result !== "sent" && s.result !== "kept") {
      // Not sent because it was under $1 → the bot settles it inside its own buckets.
      fills.push({ symbol: s.symbol, kind: s.result === "skipped" ? "internal" : "none", filledQty: 0, avgPrice: 0 });
      continue;
    }
    const o = await broker.getOrderByClientId(s.clientOrderId);
    if (!o) {
      fills.push({ symbol: s.symbol, kind: "none", filledQty: 0, avgPrice: 0 });
      continue;
    }
    if (!isFinalStatus(o.status)) return null;
    orders.push(o);
    fills.push({ symbol: s.symbol, kind: o.filledQty > 0 ? "filled" : "none", filledQty: o.filledQty, avgPrice: o.avgPrice });
  }
  return { fills, orders };
}
