// Production wiring for the "Durable rotation" bot: real KV, real bars (the Sweep Setups data
// layer), real Alpaca paper client. Used by the cron route and the admin read route.
//
// Relative imports with `.ts` extensions and no `next/*` imports.

import { getAlpacaTradingBaseUrl } from "../alpacaTrading.ts";
import { getKv } from "../store/kv.ts";
import { loadSweepBars } from "../sweep/data.ts";
import { createAlpacaBroker, isPaperEndpoint } from "./alpacaExec.ts";
import type { DurableAccountCheck, DurableRecord, DurableRunEntry, DurableViewResponse } from "./apiTypes.ts";
import { DURABLE_CONFIG, durableMode } from "./config.ts";
import { ACCOUNT_KEY, RECORD_KEY, RUNS_KEY, runDurable, type RunDeps, type RunOutcome } from "./run.ts";

export function productionDeps(): RunDeps {
  return {
    kv: getKv(),
    tradingBaseUrl: getAlpacaTradingBaseUrl(),
    broker: () => createAlpacaBroker(),
    expectedAccount: process.env.DURABLE_ALPACA_ACCOUNT,
    loadBars: async (symbols, now) => {
      const got = await loadSweepBars(symbols, { now: () => now });
      return Object.fromEntries(symbols.map((s) => [s, got[s]?.check.ok ? got[s].bars : null]));
    },
  };
}

export function runDurableCron(now = new Date()): Promise<RunOutcome> {
  return runDurable({ now, mode: durableMode(), deps: productionDeps() });
}

export async function getDurableView(): Promise<DurableViewResponse> {
  const kv = getKv();
  const mode = durableMode();
  const [paper, dry, runs, accountCheck] = await Promise.all([
    kv.get<DurableRecord>(RECORD_KEY("paper")),
    kv.get<DurableRecord>(RECORD_KEY("dry-run")),
    kv.get<DurableRunEntry[]>(RUNS_KEY),
    kv.get<DurableAccountCheck>(ACCOUNT_KEY),
  ]);
  const record = mode === "paper" ? paper ?? null : mode === "dry-run" ? dry ?? null : paper ?? dry ?? null;
  return {
    mode,
    recordMode: record?.mode ?? null,
    record,
    runs: (runs ?? []).slice(-30).reverse(),
    list: [...DURABLE_CONFIG.list],
    listReviewDue: DURABLE_CONFIG.listReviewDue,
    startCapital: DURABLE_CONFIG.startCapital,
    slots: DURABLE_CONFIG.slots,
    trailPct: DURABLE_CONFIG.trailPct,
    paperEndpoint: isPaperEndpoint(getAlpacaTradingBaseUrl()),
    expectedAccount: process.env.DURABLE_ALPACA_ACCOUNT?.trim() || null,
    accountCheck: accountCheck ?? null,
  };
}
