// Tiny key-value abstraction behind users, app config, rate limits and the shared cache.
// Three interchangeable backends (same semantics, one shared conformance test suite):
//   - Upstash Redis REST  — production (Vercel serverless has no writable, shared disk)
//   - JSON file           — local dev, survives dev-server restarts
//   - memory              — tests, and the "deployed without a KV" fallback (not persistent)
// No `next/*` or `@/` imports here so the store runs under plain `node --test`.

import { FileKv } from "./fileKv.ts";
import { MemoryKv } from "./memoryKv.ts";
import { UpstashKv } from "./upstashKv.ts";

export { UpstashError } from "./upstashKv.ts";

export interface KvSetOptions {
  /** Time to live in whole seconds; the key reads as absent afterwards. */
  exSeconds?: number;
  /** Only write when the key does not exist yet. */
  nx?: boolean;
}

export interface Kv {
  /** JSON-decoded value, or null when absent / expired. */
  get<T>(key: string): Promise<T | null>;
  /** Stores a JSON-serializable value. Returns false only when `nx` was set and the key exists. */
  set(key: string, value: unknown, opts?: KvSetOptions): Promise<boolean>;
  del(...keys: string[]): Promise<void>;
  mget<T>(keys: string[]): Promise<(T | null)[]>;
  sadd(key: string, ...members: string[]): Promise<void>;
  srem(key: string, ...members: string[]): Promise<void>;
  smembers(key: string): Promise<string[]>;
  /** Atomic counter. When the key is created by this call it gets `exSecondsOnCreate` as its TTL. */
  incr(key: string, exSecondsOnCreate?: number): Promise<number>;
  /** False for the memory fallback: data is per server instance and lost on restart. */
  isPersistent(): boolean;
}

/** Upstash REST credentials from either naming scheme (Vercel Marketplace injects KV_REST_API_*). */
export function upstashEnv(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.KV_REST_API_TOKEN?.trim() || process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

// Kept on globalThis: `next dev` can evaluate this module more than once (per route bundle / after
// HMR), and two memory backends would each see only their own half of the data.
interface KvGlobal {
  override: Kv | null;
  instance: Kv | null;
  instanceKey: string;
}
const GLOBAL_KEY = "__aimapKv";
function kvGlobal(): KvGlobal {
  const g = globalThis as unknown as Record<string, KvGlobal | undefined>;
  return (g[GLOBAL_KEY] ??= { override: null, instance: null, instanceKey: "" });
}

/**
 * Backend selection, re-evaluated per call (cheap) so tests can flip env vars:
 * KV env present → Upstash; else on Vercel → memory (isPersistent() === false, sign-up refuses);
 * else → JSON file under .cache/appdata (or AIMAP_DATA_DIR).
 */
export function getKv(): Kv {
  const g = kvGlobal();
  if (g.override) return g.override;
  const upstash = upstashEnv();
  const dir = process.env.AIMAP_DATA_DIR?.trim() || "";
  const key = upstash ? `upstash:${upstash.url}:${upstash.token.length}` : process.env.VERCEL ? "memory" : `file:${dir}`;
  if (g.instance && g.instanceKey === key) return g.instance;
  if (upstash) {
    g.instance = new UpstashKv(upstash);
  } else if (process.env.VERCEL) {
    console.warn(
      "[kv] No KV_REST_API_URL/KV_REST_API_TOKEN configured on Vercel — using a memory-only store. " +
        "Sign-ups are refused and admin settings reset on every cold start."
    );
    g.instance = new MemoryKv({ persistent: false });
  } else {
    g.instance = new FileKv(dir ? { dir } : {});
  }
  g.instanceKey = key;
  return g.instance;
}

/** Tests inject a MemoryKv here; pass null to go back to env-based selection. */
export function setKvForTests(kv: Kv | null): void {
  const g = kvGlobal();
  g.override = kv;
  g.instance = null;
  g.instanceKey = "";
}
