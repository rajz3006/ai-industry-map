// Server-only quote access for /api/quote.
//
// getSharedQuotes() is what the route serves: it filters the app-wide snapshot kept in the
// shared cache (see quoteSnapshot.ts), so upstream calls are bounded by the admin's refresh
// interval, not by the number of users. fetchQuoteMap() is the raw upstream fetch underneath —
// it has no cache of its own any more, so do not call it per request.

import { finnhubGet, getFinnhubKey, mapWithConcurrency } from "@/lib/finnhub";
import { alpacaGetSnapshots, getAlpacaCreds, type AlpacaSnapshot } from "@/lib/alpaca";
import { allUSSymbols } from "@/data/tickers";
import { getConfig } from "@/lib/auth/config";
import { rateLimit } from "@/lib/auth/rateLimit";
import { sharedCache } from "@/lib/sharedCache";
import {
  createQuoteService,
  type QuoteMap,
  type QuoteResult,
  type QuoteSnapshotResult,
} from "@/lib/quoteSnapshot";
import { publicErrorMessage } from "@/lib/safeError";

export type { QuoteMap, QuoteResult };

type FinnhubQuote = {
  c: number; // current price
  d: number; // change
  dp: number; // percent change
  h: number; // high
  l: number; // low
  o: number; // open
  pc: number; // prev close
  t: number; // timestamp (unix seconds)
};

const CONCURRENCY = 6;

async function fetchQuote(symbol: string): Promise<QuoteResult | { error: string }> {
  try {
    const q = await finnhubGet<FinnhubQuote>("/quote", { symbol });
    if (!q || (q.c === 0 && q.pc === 0)) {
      return { error: "No quote data returned for symbol" };
    }
    return {
      price: q.c,
      change: q.d,
      changePercent: q.dp,
      high: q.h,
      low: q.l,
      open: q.o,
      prevClose: q.pc,
      timestamp: q.t,
    };
  } catch (err) {
    return { error: publicErrorMessage(err, "Unknown error fetching quote") };
  }
}

const NY_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });

function quoteFromSnapshot(snap: AlpacaSnapshot | undefined): QuoteResult | null {
  const trade = snap?.latestTrade;
  const day = snap?.dailyBar;
  if (!trade || !day) return null;
  const price = trade.p;
  const tradeAt = new Date(trade.t);
  // Before the new session's first regular-hours print, dailyBar is still yesterday's bar,
  // so yesterday's close (not prevDailyBar) is the reference — same as Finnhub's `pc`.
  const newSession = NY_DATE.format(new Date(day.t)) < NY_DATE.format(tradeAt);
  const prevClose = newSession ? day.c : snap?.prevDailyBar?.c;
  if (!prevClose || prevClose <= 0 || !(price > 0)) return null;
  return {
    price,
    change: price - prevClose,
    changePercent: ((price - prevClose) / prevClose) * 100,
    high: newSession ? price : day.h,
    low: newSession ? price : day.l,
    open: newSession ? price : day.o,
    prevClose,
    timestamp: Math.floor(tradeAt.getTime() / 1000),
  };
}

/** Fetches quotes UPSTREAM for exactly the given symbols, uncached (callers go through the
 * shared snapshot — see getSharedQuotes). Never throws: failures become per-symbol `{ error }`.
 * Alpaca snapshots serve the whole batch in one request; Finnhub (one rate-limited call per
 * symbol, 50/min process-wide) is only used for symbols Alpaca can't price or when it fails. */
export async function fetchQuoteMap(symbols: string[]): Promise<QuoteMap> {
  const body: QuoteMap = {};
  let todo = symbols.slice();

  if (todo.length > 0 && getAlpacaCreds()) {
    try {
      const snaps = await alpacaGetSnapshots(todo);
      for (const s of todo) {
        const q = quoteFromSnapshot(snaps[s]);
        if (q) body[s] = q;
      }
      todo = todo.filter((s) => !body[s]);
    } catch {
      // Alpaca unavailable (bad key, outage): fall through to Finnhub for everything left.
    }
  }

  if (todo.length > 0) {
    if (!getFinnhubKey()) {
      for (const s of todo) body[s] = { error: "No quote source configured (set ALPACA_API_KEY/SECRET or FINNHUB_API_KEY)." };
    } else {
      const results = await mapWithConcurrency(todo, CONCURRENCY, fetchQuote);
      todo.forEach((s, i) => {
        body[s] = results[i];
      });
    }
  }
  // Preserve the caller's symbol order.
  return Object.fromEntries(symbols.map((s) => [s, body[s]]));
}

// --- shared snapshot ----------------------------------------------------------------------------

// The client polls every `quoteRefreshMs`; expiring the snapshot slightly earlier means each poll
// lands on a refreshed snapshot instead of racing its expiry and showing data two intervals old.
const TTL_SLACK_MS = 2_000;
// With Alpaca the whole universe is ONE upstream request, so it is one chunk. Finnhub-only
// deployments pay one rate-limited call per symbol (50/min), so smaller chunks let each finish
// and be cached independently instead of one multi-minute load.
const ALPACA_CHUNK = 1_000;
const FINNHUB_CHUNK = 40;
// App-wide (not per-user) budget for NEW upstream lookups of symbols outside the tracked universe.
const EXTRA_LOADS_PER_MINUTE = 30;

const quoteService = createQuoteService({
  cache: sharedCache,
  fetchQuotes: fetchQuoteMap,
  universe: () => allUSSymbols,
  chunkSize: () => (getAlpacaCreds() ? ALPACA_CHUNK : FINNHUB_CHUNK),
  ttlMs: async () => Math.max(1_000, (await getConfig()).quoteRefreshMs - TTL_SLACK_MS),
  allowExtraLoad: async () => {
    try {
      return (await rateLimit("quote-extra", "app", EXTRA_LOADS_PER_MINUTE, 60)).ok;
    } catch {
      return false; // no datastore → no way to count → protect the quota
    }
  },
});

/** Quotes for the requested symbols from the shared snapshot, plus the snapshot's age marker. */
export function getSharedQuotes(symbols: readonly string[]): Promise<QuoteSnapshotResult> {
  return quoteService.getQuotes(symbols);
}

/** Admin "Refresh now": the next request (on any instance) refetches from upstream. */
export function invalidateSharedQuotes(): Promise<void> {
  return quoteService.invalidate();
}
