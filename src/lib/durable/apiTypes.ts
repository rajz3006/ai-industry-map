// Shapes stored in the KV and sent to the "Durable rotation" view (GET /api/durable).
// Type-only file: safe to import from client components.

import type { SubmittedOrder } from "./alpacaExec.ts";
import type { DurableMode } from "./config.ts";
import type { BucketTrade, DurableState, PlanLogEntry, PlannedOrder } from "./strategy.ts";

export interface DurablePositionRow {
  symbol: string;
  entryDate: string;
  fill: number;
  shares: number;
  close: number;
  value: number;
  /** close ÷ fill − 1 */
  gain: number;
  maxClose: number;
  /** (1 − trailPct) × highest close */
  stop: number;
  /** close ÷ stop − 1 (how far the price can fall before the stop) */
  toStop: number;
  /** The stop triggered at this close: the bot sells at the next open. */
  stopHit: boolean;
}

export interface DurableCoreRow {
  symbol: string;
  shares: number;
  close: number;
  value: number;
}

export interface DurableSignalRow {
  symbol: string;
  signalDate: string;
  entryDate: string;
  riskAtr: number;
  dispRvol: number;
  /** "buy" = the plan buys it; otherwise why not. */
  action: "buy" | "held" | "full" | "no-money";
}

/** What the bot saw and decided at one close. */
export interface DurableSnapshot {
  session: string;
  nextSession: string;
  cash: number;
  equity: number;
  bank: number;
  pendingWithdrawal: number;
  positions: DurablePositionRow[];
  core: DurableCoreRow[];
  signals: DurableSignalRow[];
  orders: PlannedOrder[];
  submitted: SubmittedOrder[];
  log: PlanLogEntry[];
}

/** The plan for one open, kept until its fills are read back. */
export interface PendingPlan {
  decidedOn: string;
  forSession: string;
  afterClose: DurableState;
  planned: DurableState;
  orders: PlannedOrder[];
  trades: BucketTrade[];
  submitted: SubmittedOrder[];
}

export type RunStatus = "planned" | "skipped" | "waiting" | "error" | "refused" | "off";

export interface DurableRunEntry {
  at: string;
  mode: DurableMode;
  session: string | null;
  status: RunStatus;
  message: string;
  orders: number;
  equity: number | null;
}

export interface DurableRecord {
  v: 1;
  mode: Exclude<DurableMode, "off">;
  state: DurableState;
  pending: PendingPlan | null;
  snapshot: DurableSnapshot | null;
  /** The Alpaca account number of the run that wrote this record (null in test mode). */
  accountNumber: string | null;
  updatedAt: string;
}

/** The last account check (paper mode). */
export interface DurableAccountCheck {
  accountNumber: string | null;
  expected: string | null;
  at: string;
  ok: boolean;
}

export interface DurableViewResponse {
  mode: DurableMode;
  /** Which stored record is shown (the active mode's, else the other one). */
  recordMode: Exclude<DurableMode, "off"> | null;
  record: DurableRecord | null;
  runs: DurableRunEntry[];
  list: string[];
  listReviewDue: string;
  startCapital: number;
  slots: number;
  trailPct: number;
  paperEndpoint: boolean;
  /** DURABLE_ALPACA_ACCOUNT (the account number is not a secret). */
  expectedAccount: string | null;
  /** The last account check of a paper run. */
  accountCheck: DurableAccountCheck | null;
}
