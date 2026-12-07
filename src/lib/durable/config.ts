// "Durable rotation" bot (rule F1) — fixed settings. Research: research/trading-backtests/
// sweep-rotation/RESULTS-R8.md (rule F1), RESULTS-R9.md (yearly withdrawal), RESULTS-R10.md ($10k,
// fractional shares). The rule is frozen: change nothing here to "tune" it.
//
// THE LIST: today's 20 durable earners (the app's balance-sheet screen on the latest annual
// reports). Re-screen when the next annual reports land (10-Ks for calendar-year companies are
// filed Feb–Mar) and replace the list on or after `listReviewDue`. A stock that leaves the list is
// sold at the next open; the core is rebalanced to the new list at the same open.
//
// Relative imports with `.ts` extensions and no `next/*` imports: runs under `node --test`.

export type WithdrawMode = "none" | "yearly";

export interface DurableConfig {
  /** The stocks the bot may hold (signals and core). */
  list: readonly string[];
  /** When the list must be screened again (ISO date). */
  listReviewDue: string;
  /** Size of the trading account at the start, and the level that yearly withdrawals keep. */
  startCapital: number;
  /** Number of signal positions. */
  slots: number;
  /** Size of one signal position as a part of the trading account at the previous close. */
  slotPct: number;
  /** Trailing stop on the close: sell at the next open when close < (1 − trailPct) × highest close. */
  trailPct: number;
  /** When all slots are full, a new signal replaces the weakest position only if that one is at a loss. */
  swapOnlyLosers: boolean;
  /** "yearly": after the last session of a year, take out everything above startCapital. */
  withdraw: WithdrawMode;
  /** Fractional shares (the research and Alpaca both use them). */
  fractional: boolean;
  /** Slippage per side for SIMULATION only (5 bps in the research). Live orders use real fills. */
  simSlippage: number;
}

export const DURABLE_LIST = [
  "MSFT", "META", "AAPL", "NVDA", "AVGO", "AMD", "ARM", "QCOM", "CDNS", "CSCO",
  "AMAT", "LRCX", "ANET", "MPWR", "TER", "TEL", "TT", "CMI", "EME", "PWR",
] as const;

export const DURABLE_CONFIG: DurableConfig = {
  list: DURABLE_LIST,
  // Screen the list again when the annual reports for 2026 are filed (Feb–Mar 2027).
  listReviewDue: "2027-02-15",
  startCapital: 10_000,
  slots: 5,
  slotPct: 0.2,
  trailPct: 0.2,
  swapOnlyLosers: true,
  withdraw: "yearly",
  fractional: true,
  simSlippage: 5 / 10_000,
};

export type DurableMode = "off" | "dry-run" | "paper";

/** DURABLE_BOT_MODE → mode. Anything unknown (or unset) is "dry-run": the safe default. */
export function durableMode(raw: string | undefined = process.env.DURABLE_BOT_MODE): DurableMode {
  const v = raw?.trim().toLowerCase();
  if (v === "off" || v === "paper" || v === "dry-run") return v;
  return "dry-run";
}
