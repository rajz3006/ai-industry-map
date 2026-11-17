// Server-side cache shared by every user and (through the KV) every server instance, so the
// number of upstream API calls depends on the TTL, never on how many people are polling.
//
//   L1 (this process, on globalThis)  →  KV `cache:{key}@{gen}` (TTL)  →  loader()
//
// - In-flight de-duplication: concurrent callers of one key in one process share one load.
// - Cross-instance lock: before calling the loader an instance takes `cache-lock:{key}@{gen}`
//   with SET NX. Losers poll the KV for the winner's value and, after a bounded wait
//   (`lockWaitMs`), load for themselves — a crashed winner can delay others, never hang them.
// - Failures: a loader that throws caches nothing; the error reaches the callers of that one
//   load and the next call retries. PARTIAL results are the caller's call: whatever the loader
//   returns is cached as-is, and `ttlMsFor(value)` lets the caller shorten the lifetime of a
//   degraded value (or return 0 to not cache it at all).
// - KV trouble (down, throwing, value too large): degrade silently to L1 + loader, warn once,
//   and leave the KV alone for `kvRetryMs` so a dead store is not hit on every request.
// - Invalidation: `invalidate("quotes")` covers the key `quotes` and every key under `quotes:`.
//   It bumps a KV counter (`cache-gen:{prefix}`) that is folded into the L1/KV key, so other
//   instances stop using their copies the next time they re-check the counters (at most
//   `genCheckMs` later; the calling instance switches at once).
// - Freshness is judged at READ time against the ttl the caller passes now, so shortening an
//   admin-configured interval applies to already-cached values immediately.
//
// Values are shared by reference inside a process: treat them as immutable. With the KV enabled
// (the default) a value must survive a JSON round trip; pass `{ kv: false }` for Maps, huge
// payloads, or anything that should stay per-process (still gets L1 + in-flight de-dupe).
//
// Relative imports with `.ts` extensions and no `next/*` imports: runs under `node --test`.

import type { Kv } from "./store/kv.ts";
import { getKv } from "./store/kv.ts";

export interface CacheResult<T> {
  value: T;
  /** Epoch ms when the value was loaded from upstream (by whichever instance loaded it). */
  asOf: number;
}

export interface GetOrLoadOptions<T> {
  /** false = L1 + in-flight de-dupe only; no KV reads, writes or lock. Default true. */
  kv?: boolean;
  /**
   * Lifetime for this particular value, capped by the caller's ttl. Use it to keep a degraded
   * or partial result only briefly. 0 (or less) = hand it to the callers but do not cache it.
   */
  ttlMsFor?: (value: T) => number | undefined;
}

interface Entry<T = unknown> {
  v: T;
  /** Loaded-from-upstream time, epoch ms. */
  asOf: number;
  /** Hard expiry, epoch ms (asOf + the lifetime decided at load time). */
  exp: number;
}

interface GenState {
  kv: number;
  local: number;
  checkedAt: number;
}

/** Mutable per-process state; the default cache keeps its copy on globalThis. */
export interface SharedCacheState {
  l1: Map<string, Entry>;
  inflight: Map<string, Promise<CacheResult<unknown>>>;
  gens: Map<string, GenState>;
  kvDownUntil: number;
  warned: boolean;
}

export function newSharedCacheState(): SharedCacheState {
  return { l1: new Map(), inflight: new Map(), gens: new Map(), kvDownUntil: 0, warned: false };
}

export interface SharedCacheOptions {
  /** Defaults to getKv() on every call, so setKvForTests() and env changes are picked up. */
  kv?: () => Kv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  state?: SharedCacheState;
  /** How long a lock loser waits for the winner's value before loading itself. */
  lockWaitMs?: number;
  /** Poll interval while waiting on another instance's load. */
  pollMs?: number;
  /** Lock auto-expiry, so a crashed winner cannot block others for long. */
  lockTtlSec?: number;
  /** How often an instance re-reads the invalidation counters from the KV. */
  genCheckMs?: number;
  /** After a KV error, skip the KV for this long. */
  kvRetryMs?: number;
  /** Values whose JSON is larger than this stay in L1 only. */
  maxKvBytes?: number;
  /** L1 entry cap (expired entries go first, then the oldest). */
  maxEntries?: number;
  /** Cap on tracked invalidation-counter prefixes (entries with no invalidation are pruned). */
  maxGens?: number;
}

const DATA_PREFIX = "cache:";
const LOCK_PREFIX = "cache-lock:";
const GEN_PREFIX = "cache-gen:";

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function normalizeKey(key: string): string {
  return key.replace(/:+$/, "");
}

/** `a:b:c` → [`a`, `a:b`, `a:b:c`] — every prefix an invalidate() call could have named. */
function prefixesOf(key: string): string[] {
  const out: string[] = [];
  for (let i = key.indexOf(":"); i !== -1; i = key.indexOf(":", i + 1)) out.push(key.slice(0, i));
  out.push(key);
  return out;
}

export class SharedCache {
  private readonly kvFn: () => Kv;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly state: SharedCacheState;
  private readonly lockWaitMs: number;
  private readonly pollMs: number;
  private readonly lockTtlSec: number;
  private readonly genCheckMs: number;
  private readonly kvRetryMs: number;
  private readonly maxKvBytes: number;
  private readonly maxEntries: number;
  private readonly maxGens: number;

  constructor(opts: SharedCacheOptions = {}) {
    this.kvFn = opts.kv ?? getKv;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? defaultSleep;
    this.state = opts.state ?? newSharedCacheState();
    this.lockWaitMs = opts.lockWaitMs ?? 8_000;
    this.pollMs = opts.pollMs ?? 250;
    this.lockTtlSec = opts.lockTtlSec ?? 30;
    this.genCheckMs = opts.genCheckMs ?? 30_000;
    this.kvRetryMs = opts.kvRetryMs ?? 30_000;
    this.maxKvBytes = opts.maxKvBytes ?? 512_000;
    this.maxEntries = opts.maxEntries ?? 2_000;
    this.maxGens = opts.maxGens ?? 4_000;
  }

  /**
   * The cached value for `key` if it is younger than `ttlMs`, else the result of `loader()`
   * (called at most once per process at a time, and — with the KV — once across instances).
   * Rejects only if the loader does.
   */
  getOrLoad = async <T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    opts: GetOrLoadOptions<T> = {}
  ): Promise<CacheResult<T>> => {
    const k = normalizeKey(key);
    const useKv = opts.kv !== false;
    const gen = await this.genFor(k, useKv);
    const l1Key = `${k}@${gen.kv}.${gen.local}`;

    const hit = this.state.l1.get(l1Key) as Entry<T> | undefined;
    if (hit && this.fresh(hit, ttlMs)) return { value: hit.v, asOf: hit.asOf };

    const pending = this.state.inflight.get(l1Key) as Promise<CacheResult<T>> | undefined;
    if (pending) return pending;

    const load = this.loadThrough<T>(l1Key, `${k}@${gen.kv}`, ttlMs, loader, useKv, opts.ttlMsFor).finally(() => {
      if (this.state.inflight.get(l1Key) === load) this.state.inflight.delete(l1Key);
    });
    this.state.inflight.set(l1Key, load as Promise<CacheResult<unknown>>);
    return load;
  };

  /**
   * Drops `keyOrPrefix` and every key under `keyOrPrefix:` — on this instance immediately, on
   * the others within `genCheckMs` (keys cached with `{ kv: false }`: this instance only).
   */
  invalidate = async (keyOrPrefix: string): Promise<void> => {
    const p = normalizeKey(keyOrPrefix);
    if (!p) return;
    const g = this.genState(p);
    g.local += 1; // takes effect here even if the KV write below fails
    const kv = this.kvIfUp();
    if (!kv) return;
    try {
      g.kv = Math.max(g.kv, await kv.incr(GEN_PREFIX + p));
      g.checkedAt = this.now();
    } catch (err) {
      this.kvFailed(err);
    }
  };

  // --- internals --------------------------------------------------------------------------------

  private fresh(e: Entry, ttlMs: number): boolean {
    const now = this.now();
    return now < e.exp && now - e.asOf < ttlMs;
  }

  private genState(prefix: string): GenState {
    let g = this.state.gens.get(prefix);
    if (!g) {
      // One entry per distinct key prefix ever asked for. Entries that never saw an invalidation
      // (both counters 0) carry no information — dropping them only costs one counter re-read —
      // so they are pruned once the map has grown, keeping it bounded however many keys pass by.
      if (this.state.gens.size >= this.maxGens) {
        for (const [p, old] of this.state.gens) {
          if (old.kv === 0 && old.local === 0) this.state.gens.delete(p);
        }
      }
      g = { kv: 0, local: 0, checkedAt: Number.NEGATIVE_INFINITY };
      this.state.gens.set(prefix, g);
    }
    return g;
  }

  /** Summed invalidation counters of every prefix of `key`; re-read from the KV when stale. */
  private async genFor(key: string, useKv: boolean): Promise<{ kv: number; local: number }> {
    const prefixes = prefixesOf(key);
    const kv = useKv ? this.kvIfUp() : null;
    if (kv) {
      const now = this.now();
      const stale = prefixes.filter((p) => now - this.genState(p).checkedAt >= this.genCheckMs);
      if (stale.length > 0) {
        // Stamp first: concurrent callers must not all re-read, and a failure should not retry at once.
        for (const p of stale) this.genState(p).checkedAt = now;
        try {
          const values = await kv.mget<number>(stale.map((p) => GEN_PREFIX + p));
          stale.forEach((p, i) => {
            const v = values[i];
            if (typeof v === "number" && Number.isFinite(v)) {
              const g = this.genState(p);
              g.kv = Math.max(g.kv, v);
            }
          });
        } catch (err) {
          this.kvFailed(err);
        }
      }
    }
    let kvSum = 0;
    let localSum = 0;
    for (const p of prefixes) {
      const g = this.state.gens.get(p);
      if (g) {
        kvSum += g.kv;
        localSum += g.local;
      }
    }
    return { kv: kvSum, local: localSum };
  }

  private kvIfUp(): Kv | null {
    if (this.now() < this.state.kvDownUntil) return null;
    try {
      return this.kvFn();
    } catch (err) {
      this.kvFailed(err);
      return null;
    }
  }

  private kvFailed(err: unknown): void {
    this.state.kvDownUntil = this.now() + this.kvRetryMs;
    if (!this.state.warned) {
      this.state.warned = true;
      console.warn(
        "[sharedCache] KV unavailable — serving from the in-process cache and upstream only:",
        err instanceof Error ? err.message : err
      );
    }
  }

  private isEntry(e: unknown): e is Entry {
    return (
      typeof e === "object" && e !== null && "v" in e &&
      typeof (e as Entry).asOf === "number" && typeof (e as Entry).exp === "number"
    );
  }

  /** A still-fresh entry from the KV (also copied into L1), or null. Throws on KV errors. */
  private async readKv<T>(kv: Kv, dataKey: string, l1Key: string, ttlMs: number): Promise<CacheResult<T> | null> {
    const e = await kv.get<unknown>(DATA_PREFIX + dataKey);
    if (!this.isEntry(e) || !this.fresh(e, ttlMs)) return null;
    this.putL1(l1Key, e);
    return { value: e.v as T, asOf: e.asOf };
  }

  private putL1(l1Key: string, e: Entry): void {
    const l1 = this.state.l1;
    if (l1.size >= this.maxEntries && !l1.has(l1Key)) {
      const now = this.now();
      for (const [k, old] of l1) if (old.exp <= now) l1.delete(k);
      for (const k of l1.keys()) {
        if (l1.size < this.maxEntries) break;
        l1.delete(k); // Map iterates in insertion order → oldest first
      }
    }
    l1.set(l1Key, e);
  }

  private async loadThrough<T>(
    l1Key: string,
    dataKey: string,
    ttlMs: number,
    loader: () => Promise<T>,
    useKv: boolean,
    ttlMsFor: ((value: T) => number | undefined) | undefined
  ): Promise<CacheResult<T>> {
    let kv = useKv ? this.kvIfUp() : null;
    let locked = false;
    const lockKey = LOCK_PREFIX + dataKey;

    if (kv) {
      try {
        const shared = await this.readKv<T>(kv, dataKey, l1Key, ttlMs);
        if (shared) return shared;
        const deadline = this.now() + this.lockWaitMs;
        for (;;) {
          if (await kv.set(lockKey, 1, { nx: true, exSeconds: this.lockTtlSec })) {
            locked = true;
            // The previous holder may have stored its value between our read and our lock.
            const late = await this.readKv<T>(kv, dataKey, l1Key, ttlMs);
            if (late) {
              await kv.del(lockKey);
              return late;
            }
            break;
          }
          if (this.now() >= deadline) break; // waited long enough: load without the lock
          await this.sleep(this.pollMs);
          const theirs = await this.readKv<T>(kv, dataKey, l1Key, ttlMs);
          if (theirs) return theirs;
        }
      } catch (err) {
        this.kvFailed(err);
        kv = null; // a lock we may hold simply expires
      }
    }

    try {
      const value = await loader();
      const asOf = this.now();
      const own = ttlMsFor?.(value);
      const life = Math.min(ttlMs, typeof own === "number" && Number.isFinite(own) ? own : ttlMs);
      if (life > 0) {
        const entry: Entry<T> = { v: value, asOf, exp: asOf + life };
        this.putL1(l1Key, entry);
        if (kv) {
          try {
            const json = JSON.stringify(entry);
            if (json !== undefined && json.length <= this.maxKvBytes) {
              await kv.set(DATA_PREFIX + dataKey, entry, { exSeconds: Math.max(1, Math.ceil(life / 1000)) });
            }
          } catch (err) {
            this.kvFailed(err);
            kv = null;
          }
        }
      }
      return { value, asOf };
    } finally {
      if (locked && kv) {
        try {
          await kv.del(lockKey);
        } catch (err) {
          this.kvFailed(err);
        }
      }
    }
  }
}

export function createSharedCache(opts: SharedCacheOptions = {}): SharedCache {
  return new SharedCache(opts);
}

// The app-wide instance. Its state lives on globalThis because `next dev` can evaluate this
// module once per route bundle, and every copy must see the same L1 / in-flight loads.
const GLOBAL_KEY = "__aimapSharedCache";
function globalState(): SharedCacheState {
  const g = globalThis as unknown as Record<string, SharedCacheState | undefined>;
  return (g[GLOBAL_KEY] ??= newSharedCacheState());
}

export const sharedCache: SharedCache = new SharedCache({ state: globalState() });
export const getOrLoad = sharedCache.getOrLoad;
export const invalidate = sharedCache.invalidate;
