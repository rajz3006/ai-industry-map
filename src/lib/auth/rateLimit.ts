// Fixed-window rate limiter on the KV (key rl:{bucket}:{id}:{window}, an atomic counter that
// expires with its window). Shared across server instances when the KV is Upstash. A fixed window
// can let through up to 2× the limit across a window boundary; that is fine for the purpose here
// (slowing password guessing and protecting free-tier API quotas).

import { createHash } from "node:crypto";
import { getKv } from "../store/kv.ts";

export interface RateLimitResult {
  ok: boolean;
  /** Requests counted in the current window, including this one. */
  count: number;
  limit: number;
  /** Seconds until the current window ends (use as Retry-After when !ok). */
  retryAfterSec: number;
}

function windowOf(nowMs: number, windowSec: number): { index: number; retryAfterSec: number } {
  const windowMs = windowSec * 1000;
  const index = Math.floor(nowMs / windowMs);
  return { index, retryAfterSec: Math.max(1, Math.ceil(((index + 1) * windowMs - nowMs) / 1000)) };
}

// Ids come from request data (IPs, emails, user ids): keep keys short and free of odd characters.
function safeId(id: string): string {
  return /^[A-Za-z0-9._:@-]{1,64}$/.test(id) ? id : rateKeyFor(id);
}

/** Stable short token for an arbitrary string (e.g. an email) to use as a rate-limit id. */
export function rateKeyFor(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 32);
}

/**
 * Counts one request for (bucket, id). Throws when the KV is unreachable — the caller decides
 * whether that fails open or closed.
 */
export async function rateLimit(
  bucket: string,
  id: string,
  limit: number,
  windowSec: number,
  nowMs: number = Date.now()
): Promise<RateLimitResult> {
  const { index, retryAfterSec } = windowOf(nowMs, windowSec);
  const count = await getKv().incr(`rl:${bucket}:${safeId(id)}:${index}`, windowSec);
  return { ok: count <= limit, count, limit, retryAfterSec };
}

/**
 * Current counts for several (bucket, id) pairs WITHOUT counting a request — one KV round trip
 * (MGET). Used where only some outcomes should be counted (failed logins): look first, count
 * later. A missing counter reads as 0. Throws when the KV is unreachable.
 */
export async function rateLimitPeek(
  checks: readonly { bucket: string; id: string; windowSec: number }[],
  nowMs: number = Date.now()
): Promise<number[]> {
  if (checks.length === 0) return [];
  const keys = checks.map((c) => `rl:${c.bucket}:${safeId(c.id)}:${windowOf(nowMs, c.windowSec).index}`);
  const values = await getKv().mget<unknown>(keys);
  return values.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : 0));
}

/** Seconds until the fixed window containing `nowMs` ends. */
export function windowRetryAfterSec(windowSec: number, nowMs: number = Date.now()): number {
  return windowOf(nowMs, windowSec).retryAfterSec;
}

// In-process fallback, on globalThis for the same "module may be loaded twice in dev" reason as
// the stores.
const GLOBAL_KEY = "__aimapLocalRateLimit";
function localCounters(): Map<string, number> {
  const g = globalThis as unknown as Record<string, Map<string, number> | undefined>;
  return (g[GLOBAL_KEY] ??= new Map<string, number>());
}

/**
 * Same contract as rateLimit() but counted in this process only. Used where a request must still
 * be throttled while the KV is down (the admin login, which has to keep working without it).
 */
export function localRateLimit(
  bucket: string,
  id: string,
  limit: number,
  windowSec: number,
  nowMs: number = Date.now()
): RateLimitResult {
  const { index, retryAfterSec } = windowOf(nowMs, windowSec);
  const counters = localCounters();
  const suffix = `:${index}`;
  // Old windows are dead weight; sweep them once the map has grown a little.
  if (counters.size > 500) {
    for (const key of counters.keys()) if (!key.endsWith(suffix)) counters.delete(key);
  }
  const key = `${bucket}:${safeId(id)}${suffix}`;
  const count = (counters.get(key) ?? 0) + 1;
  counters.set(key, count);
  return { ok: count <= limit, count, limit, retryAfterSec };
}

/** In-process counterpart of rateLimitPeek() for one (bucket, id). */
export function localRateLimitPeek(bucket: string, id: string, windowSec: number, nowMs: number = Date.now()): number {
  return localCounters().get(`${bucket}:${safeId(id)}:${windowOf(nowMs, windowSec).index}`) ?? 0;
}
