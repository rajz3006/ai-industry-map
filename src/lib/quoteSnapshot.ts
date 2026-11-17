// The app-wide quote snapshot behind /api/quote.
//
// Invariant: upstream quote calls are bounded by the admin's refresh interval, not by how many
// users poll or how often. Every request is answered by FILTERING cached snapshots:
//
// - The tracked universe (every US symbol on the map) is split into fixed chunks; each chunk is
//   one sharedCache entry (`quotes:u:…`) loaded by ONE batched upstream call and kept for the
//   interval. With Alpaca configured the whole universe is a single chunk → one upstream call
//   per interval for the whole app, whatever subset each request asks for.
// - A symbol outside the universe gets its own entry (`quotes:x:{SYM}`) with the same interval.
//   Because anyone could invent symbols, these are capped three ways: a strict symbol shape, at
//   most MAX_EXTRA_PER_REQUEST per request, and an app-wide budget for NEW upstream lookups
//   (`allowExtraLoad`). Over the cap the symbol gets an `{ error }` entry, never an upstream call.
// - Errors must not poison a whole interval: a chunk that came back mostly errors (upstream
//   outage, missing key) is kept only ERROR_TTL_MS, and an extra symbol's error at most
//   EXTRA_ERROR_TTL_MS. A few permanently unpriceable symbols do not shorten the chunk's life.
//
// No `next/*` or `@/` imports: the invariant is unit-tested with `node --test`.

import { publicErrorMessage } from "./safeError.ts";
import type { CacheResult, GetOrLoadOptions } from "./sharedCache.ts";

export interface QuoteResult {
  price: number;
  change: number;
  changePercent: number;
  high: number;
  low: number;
  open: number;
  prevClose: number;
  timestamp: number;
}

export type QuoteEntry = QuoteResult | { error: string };
export type QuoteMap = Record<string, QuoteEntry>;

/** Ticker shape accepted by /api/quote (covers BRK.B, RDS-A, 7203.T-style symbols). */
export const QUOTE_SYMBOL_RE = /^[A-Z0-9][A-Z0-9.\-]{0,11}$/;
export const MAX_SYMBOLS_PER_REQUEST = 100;
export const MAX_EXTRA_PER_REQUEST = 5;
export const ERROR_TTL_MS = 15_000;
export const EXTRA_ERROR_TTL_MS = 60_000;
/** Invalidate this prefix to force the next request to refetch (admin "Refresh now"). */
export const QUOTE_CACHE_PREFIX = "quotes";

export interface QuoteCache {
  getOrLoad<T>(key: string, ttlMs: number, loader: () => Promise<T>, opts?: GetOrLoadOptions<T>): Promise<CacheResult<T>>;
  invalidate(keyOrPrefix: string): Promise<void>;
}

export interface QuoteServiceDeps {
  cache: QuoteCache;
  /** One batched upstream fetch for exactly these symbols; must resolve with an entry per symbol. */
  fetchQuotes: (symbols: string[]) => Promise<QuoteMap>;
  /** The tracked universe (stable order). */
  universe: () => readonly string[];
  /** Symbols per universe chunk (≥ universe size = one snapshot for everything). */
  chunkSize: () => number;
  /** Current snapshot lifetime — read per request so an admin change applies without a redeploy. */
  ttlMs: () => Promise<number>;
  /** App-wide budget for upstream lookups of symbols outside the universe. */
  allowExtraLoad: () => Promise<boolean>;
  now?: () => number;
}

export interface QuoteSnapshotResult {
  /** One entry per requested symbol, in request order. */
  body: QuoteMap;
  /** Oldest load time (epoch ms) among the snapshots that answered this request. */
  asOf: number;
}

class ExtraBudgetError extends Error {}

/** `?symbols=a,b` → upper-cased, de-duplicated, capped list (shape is validated per symbol later). */
export function parseSymbolsParam(param: string): string[] {
  return Array.from(
    new Set(
      param
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    )
  ).slice(0, MAX_SYMBOLS_PER_REQUEST);
}

// Cheap stable fingerprint so a deploy that changes the universe never reads a chunk cached for
// a different symbol list.
function fingerprint(symbols: readonly string[]): string {
  let h = 5381;
  for (const s of symbols) {
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    h = ((h << 5) + h + 44) | 0;
  }
  return (h >>> 0).toString(36);
}

function mostlyErrors(map: QuoteMap, symbols: readonly string[]): boolean {
  if (symbols.length === 0) return false;
  let errors = 0;
  for (const s of symbols) {
    const q = map[s];
    if (!q || "error" in q) errors++;
  }
  return errors * 2 > symbols.length;
}

export function createQuoteService(deps: QuoteServiceDeps) {
  const now = deps.now ?? Date.now;

  async function getQuotes(requested: readonly string[]): Promise<QuoteSnapshotResult> {
    const ttlMs = await deps.ttlMs();
    const universe = deps.universe();
    const size = Math.max(1, Math.floor(deps.chunkSize()));
    const indexOf = new Map(universe.map((s, i) => [s, i] as const));

    const body: QuoteMap = {};
    const chunkIds = new Set<number>();
    const extras: string[] = [];
    for (const sym of requested) {
      const idx = indexOf.get(sym);
      if (idx !== undefined) chunkIds.add(Math.floor(idx / size));
      else if (!QUOTE_SYMBOL_RE.test(sym)) body[sym] = { error: "Invalid symbol" };
      else if (extras.length < MAX_EXTRA_PER_REQUEST) extras.push(sym);
      else body[sym] = { error: "Too many symbols outside the tracked list in one request" };
    }

    let oldest = Number.POSITIVE_INFINITY;

    const chunkLoads = Array.from(chunkIds, async (id) => {
      const symbols = universe.slice(id * size, (id + 1) * size);
      let value: QuoteMap = {};
      let failure: string | null = null;
      try {
        const hit = await deps.cache.getOrLoad<QuoteMap>(
          `${QUOTE_CACHE_PREFIX}:u:${id}:${fingerprint(symbols)}`,
          ttlMs,
          () => deps.fetchQuotes(symbols),
          { ttlMsFor: (map) => (mostlyErrors(map, symbols) ? ERROR_TTL_MS : undefined) }
        );
        value = hit.value;
        oldest = Math.min(oldest, hit.asOf);
      } catch (err) {
        failure = publicErrorMessage(err, "Unknown error fetching quote");
      }
      for (const sym of requested) {
        const idx = indexOf.get(sym);
        if (idx !== undefined && Math.floor(idx / size) === id) {
          body[sym] = failure !== null ? { error: failure } : (value[sym] ?? { error: "No quote data returned for symbol" });
        }
      }
    });

    const extraLoads = extras.map(async (sym) => {
      try {
        const { value, asOf } = await deps.cache.getOrLoad<QuoteEntry>(
          `${QUOTE_CACHE_PREFIX}:x:${sym}`,
          ttlMs,
          async () => {
            if (!(await deps.allowExtraLoad())) throw new ExtraBudgetError();
            return (await deps.fetchQuotes([sym]))[sym] ?? { error: "No quote data returned for symbol" };
          },
          { ttlMsFor: (q) => ("error" in q ? EXTRA_ERROR_TTL_MS : undefined) }
        );
        oldest = Math.min(oldest, asOf);
        body[sym] = value;
      } catch (err) {
        body[sym] = {
          error:
            err instanceof ExtraBudgetError
              ? "Quote lookups for symbols outside the tracked list are temporarily limited. Try again shortly."
              : publicErrorMessage(err, "Unknown error fetching quote"),
        };
      }
    });

    await Promise.all([...chunkLoads, ...extraLoads]);

    return {
      body: Object.fromEntries(requested.map((s) => [s, body[s]])),
      asOf: Number.isFinite(oldest) ? oldest : now(),
    };
  }

  /** Drop every quote snapshot (all instances) so the next request refetches. */
  function invalidate(): Promise<void> {
    return deps.cache.invalidate(QUOTE_CACHE_PREFIX);
  }

  return { getQuotes, invalidate };
}
