// Server-only Finnhub client helper: key handling, a tiny in-memory TTL cache,
// and a small concurrency limiter for batch requests (free tier: 60 calls/min).

import { BoundedTtlCache, RateGateBusyError, RollingRateGate } from "./bounded.ts";

const BASE_URL = "https://finnhub.io/api/v1";

export function getFinnhubKey(): string | null {
  const key = process.env.FINNHUB_API_KEY;
  return key && key.trim().length > 0 ? key.trim() : null;
}

// Shared by every provider client in src/lib (profiles, news, earnings, SEC, FMP…). Keys used to be
// built from request input and never swept, so the Map grew for as long as the process lived;
// it is now capped (oldest-first eviction + periodic sweep of expired entries). Kept on
// globalThis because `next dev` can evaluate this module once per route bundle.
const CACHE_MAX_ENTRIES = 3_000;
const CACHE_GLOBAL_KEY = "__aimapProviderCache";
function providerCache(): BoundedTtlCache {
  const g = globalThis as unknown as Record<string, BoundedTtlCache | undefined>;
  return (g[CACHE_GLOBAL_KEY] ??= new BoundedTtlCache({ maxEntries: CACHE_MAX_ENTRIES }));
}

/** Simple per-process TTL cache. Not shared across serverless instances, but cuts
 * duplicate calls within a single warm instance between polls. */
export function cacheGet<T>(key: string): T | undefined {
  return providerCache().get<T>(key);
}

export function cacheSet<T>(key: string, value: T, ttlMs: number): void {
  providerCache().set(key, value, ttlMs);
}

export class FinnhubError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "FinnhubError";
    this.status = status;
  }
}

// Shared, process-wide rolling-window rate limiter for ALL outbound Finnhub calls,
// regardless of which route makes them. Free tier caps at 60 req/min; each route's own
// mapWithConcurrency(6) limiter only bounds concurrency *within* that one route, so e.g.
// a page load firing /api/quote and /api/earnings at once (45 symbols each) could burst
// ~90 near-simultaneous calls and get 429'd across the board. This queues calls so the
// combined total across every route stays under the cap, and backs off on a 429 that
// still slips through (e.g. from load before this process's window has any history).
const RATE_LIMIT = 50; // stay safely under Finnhub's 60/min free-tier cap
const WINDOW_MS = 60_000;
// Callers allowed to sleep for a slot. A cold start legitimately queues roughly one call per
// tracked symbol (~100); anything far beyond that could only be served minutes later, so it
// fails fast with a 429-style error instead of piling up timers.
const MAX_WAITERS = 200;
const GATE_GLOBAL_KEY = "__aimapFinnhubGate";
function rateGate(): RollingRateGate {
  const g = globalThis as unknown as Record<string, RollingRateGate | undefined>;
  return (g[GATE_GLOBAL_KEY] ??= new RollingRateGate({ limit: RATE_LIMIT, windowMs: WINDOW_MS, maxWaiters: MAX_WAITERS }));
}

async function waitForRateLimitSlot(): Promise<void> {
  try {
    await rateGate().acquire();
  } catch (err) {
    if (err instanceof RateGateBusyError) {
      throw new FinnhubError("Finnhub is busy (too many requests queued). Try again in a minute.", 429);
    }
    throw err;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function finnhubGet<T>(path: string, params: Record<string, string | number>): Promise<T> {
  const key = getFinnhubKey();
  if (!key) {
    throw new FinnhubError("FINNHUB_API_KEY is not configured on the server.");
  }
  const qs = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    token: key,
  });
  const url = `${BASE_URL}${path}?${qs.toString()}`;

  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    await waitForRateLimitSlot();
    let res: Response;
    try {
      res = await fetch(url, {
        // Finnhub responses change frequently; caching is handled by our own layer + route headers.
        cache: "no-store",
      });
    } catch {
      // The URL carries the API key as `token=`; a raw network error must not travel upwards.
      throw new FinnhubError(`Finnhub request could not be sent for ${path}`);
    }
    if (res.status === 429 && attempt < MAX_ATTEMPTS) {
      await sleep(500 * attempt);
      continue;
    }
    if (!res.ok) {
      throw new FinnhubError(`Finnhub request failed (${res.status}) for ${path}`, res.status);
    }
    return (await res.json()) as T;
  }
  throw new FinnhubError(`Finnhub request failed (429, rate limited) for ${path}`, 429);
}

/** Runs async tasks with a max concurrency, preserving input order in the output array. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
