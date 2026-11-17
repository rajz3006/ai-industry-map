// In-memory KV backend. Used directly by unit tests and as the non-persistent fallback when the
// app is deployed without a KV, and reused by FileKv as its "apply one operation to the loaded
// state" engine so the file and memory backends cannot drift apart.

import type { Kv, KvSetOptions } from "./kv.ts";

/** One stored key: either a JSON value (`v`) or a set of strings (`s`), plus an optional expiry. */
export interface KvEntry {
  v?: unknown;
  s?: string[];
  /** Expiry as epoch milliseconds; absent = never expires. */
  e?: number;
}

export interface MemoryKvOptions {
  data?: Map<string, KvEntry>;
  /** Injectable clock so TTL tests do not have to sleep. */
  now?: () => number;
  persistent?: boolean;
}

// Round-trip through JSON so callers get exactly what a remote store would give back: no shared
// object references between writer and reader, `undefined` fields dropped.
function jsonClone(value: unknown): unknown {
  const text = JSON.stringify(value);
  return text === undefined ? null : JSON.parse(text);
}

export class MemoryKv implements Kv {
  private data: Map<string, KvEntry>;
  private now: () => number;
  private persistent: boolean;

  constructor(opts: MemoryKvOptions = {}) {
    this.data = opts.data ?? new Map<string, KvEntry>();
    this.now = opts.now ?? Date.now;
    this.persistent = opts.persistent ?? false;
  }

  /** Live entry or undefined; expired entries are dropped on sight. */
  private live(key: string): KvEntry | undefined {
    const entry = this.data.get(key);
    if (!entry) return undefined;
    if (entry.e !== undefined && entry.e <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return entry;
  }

  async get<T>(key: string): Promise<T | null> {
    const entry = this.live(key);
    if (!entry || entry.v === undefined) return null;
    return jsonClone(entry.v) as T;
  }

  async set(key: string, value: unknown, opts: KvSetOptions = {}): Promise<boolean> {
    if (opts.nx && this.live(key)) return false;
    const entry: KvEntry = { v: jsonClone(value) };
    if (opts.exSeconds !== undefined) entry.e = this.now() + opts.exSeconds * 1000;
    this.data.set(key, entry);
    return true;
  }

  async del(...keys: string[]): Promise<void> {
    for (const key of keys) this.data.delete(key);
  }

  async mget<T>(keys: string[]): Promise<(T | null)[]> {
    const out: (T | null)[] = [];
    for (const key of keys) out.push(await this.get<T>(key));
    return out;
  }

  async sadd(key: string, ...members: string[]): Promise<void> {
    if (members.length === 0) return;
    const entry = this.live(key);
    const set = new Set(entry?.s ?? []);
    for (const m of members) set.add(m);
    this.data.set(key, { ...(entry?.e !== undefined ? { e: entry.e } : {}), s: Array.from(set) });
  }

  async srem(key: string, ...members: string[]): Promise<void> {
    const entry = this.live(key);
    if (!entry?.s) return;
    const drop = new Set(members);
    const rest = entry.s.filter((m) => !drop.has(m));
    // Redis removes a set key when its last member goes; mirror that.
    if (rest.length === 0) this.data.delete(key);
    else entry.s = rest;
  }

  async smembers(key: string): Promise<string[]> {
    return [...(this.live(key)?.s ?? [])];
  }

  async incr(key: string, exSecondsOnCreate?: number): Promise<number> {
    const entry = this.live(key);
    if (entry && typeof entry.v === "number") {
      entry.v += 1;
      return entry.v;
    }
    const created: KvEntry = { v: 1 };
    if (exSecondsOnCreate !== undefined) created.e = this.now() + exSecondsOnCreate * 1000;
    this.data.set(key, created);
    return 1;
  }

  isPersistent(): boolean {
    return this.persistent;
  }

  /** Drops every expired key (FileKv calls this before writing so the file does not grow forever). */
  purgeExpired(): void {
    const now = this.now();
    for (const [key, entry] of this.data) {
      if (entry.e !== undefined && entry.e <= now) this.data.delete(key);
    }
  }
}
