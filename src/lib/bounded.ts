// Two small bounded primitives behind the provider clients, so that no amount of requests can
// grow a process's memory or its queue of sleeping callers without limit.
// No imports: unit-tested with `node --test`.

interface TtlEntry {
  value: unknown;
  expiresAt: number;
}

/**
 * TTL cache with a hard entry cap. When full, expired entries are dropped first, then the
 * oldest-inserted ones (a Map iterates in insertion order). Expired entries are also swept every
 * `sweepEvery` writes so a cache that never fills still lets go of dead values.
 */
export class BoundedTtlCache {
  private readonly map = new Map<string, TtlEntry>();
  private readonly maxEntries: number;
  private readonly sweepEvery: number;
  private readonly now: () => number;
  private writes = 0;

  constructor(opts: { maxEntries: number; sweepEvery?: number; now?: () => number }) {
    this.maxEntries = Math.max(1, Math.floor(opts.maxEntries));
    this.sweepEvery = Math.max(1, Math.floor(opts.sweepEvery ?? 256));
    this.now = opts.now ?? Date.now;
  }

  get size(): number {
    return this.map.size;
  }

  get<T>(key: string): T | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (this.now() > hit.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value as T;
  }

  set(key: string, value: unknown, ttlMs: number): void {
    this.writes += 1;
    if (this.writes % this.sweepEvery === 0) this.sweepExpired();
    // Re-inserting moves the key to the "newest" end, so a refreshed value is not evicted first.
    this.map.delete(key);
    if (this.map.size >= this.maxEntries) {
      this.sweepExpired();
      for (const oldest of this.map.keys()) {
        if (this.map.size < this.maxEntries) break;
        this.map.delete(oldest);
      }
    }
    this.map.set(key, { value, expiresAt: this.now() + ttlMs });
  }

  /** Drops every expired entry; returns how many were removed. */
  sweepExpired(): number {
    const now = this.now();
    let removed = 0;
    for (const [key, entry] of this.map) {
      if (now > entry.expiresAt) {
        this.map.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

/** Thrown by RollingRateGate.acquire() when too many callers are already waiting. */
export class RateGateBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateGateBusyError";
  }
}

/**
 * Rolling-window call gate: at most `limit` acquisitions per `windowMs`; further callers sleep
 * until a slot frees up. The number of sleepers is capped — beyond `maxWaiters` a caller fails
 * immediately instead of joining a queue that could only be served minutes later (by which time
 * the HTTP request behind it has long timed out, while its timer and closure are still held).
 */
export class RollingRateGate {
  private readonly stamps: number[] = [];
  private waiters = 0;
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxWaiters: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: {
    limit: number;
    windowMs: number;
    maxWaiters: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  }) {
    this.limit = opts.limit;
    this.windowMs = opts.windowMs;
    this.maxWaiters = opts.maxWaiters;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  get waiting(): number {
    return this.waiters;
  }

  private tryTake(): number | null {
    const now = this.now();
    while (this.stamps.length && now - this.stamps[0] > this.windowMs) this.stamps.shift();
    if (this.stamps.length < this.limit) {
      this.stamps.push(now);
      return null;
    }
    return Math.max(this.windowMs - (now - this.stamps[0]) + 25, 50);
  }

  /** Resolves when the caller may make its call; rejects with RateGateBusyError when the queue is full. */
  async acquire(): Promise<void> {
    let waitMs = this.tryTake();
    if (waitMs === null) return;
    if (this.waiters >= this.maxWaiters) {
      throw new RateGateBusyError("Too many requests are already waiting for this data provider.");
    }
    this.waiters += 1;
    try {
      while (waitMs !== null) {
        await this.sleep(waitMs);
        waitMs = this.tryTake();
      }
    } finally {
      this.waiters -= 1;
    }
  }
}
