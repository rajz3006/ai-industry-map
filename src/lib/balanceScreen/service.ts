// Keeps every tracked symbol's cash-flow/balance-sheet profile current — without re-reading EDGAR
// on every request.
//
// How it stays fresh:
//   - Each symbol's computed profile is stored in the KV together with the accession number of the
//     10-K/10-Q/20-F/40-F it was computed from.
//   - At most every RECHECK_MS the symbol's latest periodic filing is looked up again (the
//     submissions JSON is cached and shared with the Catalyst Radar, so this is cheap). A new
//     accession number means new financial statements, so only then is the company's (large)
//     company-facts file fetched and the profile recomputed.
//   - Work per request is bounded (CHECKS_PER_REQUEST, COMPUTES_PER_REQUEST). The client keeps
//     polling while `pending > 0`, so a cold start fills in over a few requests — the same pattern
//     as /api/entry-range.

import { allUSSymbols } from "@/data/tickers";
import { getKv } from "@/lib/store/kv";
import { mapWithConcurrency } from "@/lib/finnhub";
import { fetchCompanyFacts, latestPeriodicFiling, type LatestPeriodicFiling } from "@/lib/secFilings";
import { publicErrorMessage } from "@/lib/safeError";
import { screenCompany, SPECIAL_SYMBOLS, type CompanyFacts, type ScreenResult, type Tier } from "./compute";

/** Bump when the rules in compute.ts change, so stored results are recomputed. */
export const SCREEN_VERSION = 1;

const RECHECK_MS = 6 * 60 * 60 * 1000;
const CHECKS_PER_REQUEST = 30;
const COMPUTES_PER_REQUEST = 5;
const CHECK_CONCURRENCY = 4;
const COMPUTE_CONCURRENCY = 2;
// Not a TTL for freshness (the accession check does that): just stops abandoned symbols living forever.
const KEEP_SECONDS = 180 * 24 * 60 * 60;

interface Stored {
  version: number;
  accession: string;
  form: string;
  filingDate: string;
  checkedAt: number;
  computedAt: number;
  outcome: { ok: true; result: ScreenResult } | { ok: false; reason: string };
}

export type ScreenEntry =
  | {
      status: "ready";
      tier: Tier;
      result: ScreenResult;
      /** The filing the numbers come from. */
      source: { form: string; filingDate: string; accession: string };
      computedAt: number;
    }
  | { status: "special"; tier: "Special" }
  | { status: "unavailable"; tier: "Not screened"; reason: string };

export interface BalanceScreenResponse {
  asOf: string;
  totalSymbols: number;
  /** Symbols still waiting on a first computation or a recomputation after a new filing. */
  pending: number;
  entries: Record<string, ScreenEntry>;
}

const key = (symbol: string) => `balance-screen:v${SCREEN_VERSION}:${symbol}`;

function toEntry(s: Stored): ScreenEntry {
  if (s.outcome.ok) {
    return {
      status: "ready",
      tier: s.outcome.result.tier,
      result: s.outcome.result,
      source: { form: s.form, filingDate: s.filingDate, accession: s.accession },
      computedAt: s.computedAt,
    };
  }
  return { status: "unavailable", tier: "Not screened", reason: s.outcome.reason };
}

async function computeAndStore(symbol: string, filing: LatestPeriodicFiling): Promise<Stored> {
  const facts = (await fetchCompanyFacts(symbol)) as CompanyFacts | null;
  const outcome = screenCompany(symbol, facts);
  const now = Date.now();
  const stored: Stored = {
    version: SCREEN_VERSION,
    accession: filing.accession,
    form: filing.form,
    filingDate: filing.filingDate,
    checkedAt: now,
    computedAt: now,
    outcome: outcome.ok ? { ok: true, result: outcome.result } : { ok: false, reason: outcome.reason },
  };
  await getKv().set(key(symbol), stored, { exSeconds: KEEP_SECONDS });
  return stored;
}

export async function getBalanceScreen(): Promise<BalanceScreenResponse> {
  const kv = getKv();
  const symbols = Array.from(new Set(allUSSymbols.map((s) => s.toUpperCase())));
  const entries: Record<string, ScreenEntry> = {};

  const screened = symbols.filter((s) => {
    if (SPECIAL_SYMBOLS.has(s)) {
      entries[s] = { status: "special", tier: "Special" };
      return false;
    }
    return true;
  });

  const stored = await kv.mget<Stored>(screened.map(key));
  const have = new Map<string, Stored>();
  screened.forEach((s, i) => {
    const v = stored[i];
    if (v && v.version === SCREEN_VERSION) have.set(s, v);
  });

  const now = Date.now();
  const toCheck: string[] = [];
  const toCompute: string[] = [];
  for (const s of screened) {
    const v = have.get(s);
    if (!v) toCompute.push(s);
    else if (now - v.checkedAt >= RECHECK_MS) toCheck.push(s);
  }

  // 1. Re-check symbols whose last look is old: did a new 10-K/10-Q appear?
  const failed = new Map<string, string>();
  await mapWithConcurrency(toCheck.slice(0, CHECKS_PER_REQUEST), CHECK_CONCURRENCY, async (s) => {
    const prev = have.get(s);
    if (!prev) return;
    try {
      const latest = await latestPeriodicFiling(s);
      if (!latest || latest.accession === prev.accession) {
        const refreshed: Stored = { ...prev, checkedAt: now };
        have.set(s, refreshed);
        await kv.set(key(s), refreshed, { exSeconds: KEEP_SECONDS });
      } else {
        toCompute.push(s); // new filing → recompute (the old result stays visible until then)
      }
    } catch {
      // EDGAR hiccup: keep showing the stored result and look again on a later request.
    }
  });

  // 2. Compute what is missing or out of date, a few per request.
  const batch = toCompute.slice(0, COMPUTES_PER_REQUEST);
  await mapWithConcurrency(batch, COMPUTE_CONCURRENCY, async (s) => {
    try {
      const filing = await latestPeriodicFiling(s);
      if (!filing) {
        // No annual/quarterly report on EDGAR (foreign filer on 6-K, or no CIK match).
        const stored: Stored = {
          version: SCREEN_VERSION,
          accession: "none",
          form: "—",
          filingDate: "",
          checkedAt: Date.now(),
          computedAt: Date.now(),
          outcome: { ok: false, reason: "No 10-K, 10-Q, 20-F or 40-F on EDGAR for this symbol" },
        };
        await kv.set(key(s), stored, { exSeconds: KEEP_SECONDS });
        have.set(s, stored);
        return;
      }
      have.set(s, await computeAndStore(s, filing));
    } catch (err) {
      // Transient failure: not stored, so the next request retries.
      failed.set(s, publicErrorMessage(err, "EDGAR lookup failed"));
    }
  });

  let pending = 0;
  for (const s of screened) {
    const v = have.get(s);
    if (v) {
      entries[s] = toEntry(v);
      // A changed filing that has not been recomputed yet still counts as pending.
      if (toCompute.includes(s) && !batch.includes(s)) pending += 1;
    } else if (failed.has(s)) {
      entries[s] = { status: "unavailable", tier: "Not screened", reason: `${failed.get(s)} — will retry` };
    } else {
      pending += 1;
    }
  }

  return { asOf: new Date().toISOString(), totalSymbols: symbols.length, pending, entries };
}
