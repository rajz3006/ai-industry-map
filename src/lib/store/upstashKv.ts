// Production KV backend: Upstash Redis over its REST API with plain fetch (no SDK — the project
// rule is "no new dependencies"). One command = POST <base> with a JSON array body; a transaction
// = POST <base>/multi-exec with an array of commands. Values are stored JSON-encoded so get()
// returns exactly what set() was given.

import type { Kv, KvSetOptions } from "./kv.ts";

export class UpstashError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "UpstashError";
    this.status = status;
  }
}

type Command = (string | number)[];
// A stuck KV call must not hang every request behind it (every guarded route reads the store).
const TIMEOUT_MS = 5000;

function decode<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    // Not written by us (or written by a plain redis client): hand the raw string back.
    return raw as unknown as T;
  }
}

export class UpstashKv implements Kv {
  private url: string;
  private token: string;

  constructor(opts: { url: string; token: string }) {
    this.url = opts.url.replace(/\/+$/, "");
    this.token = opts.token;
  }

  private async post(path: string, body: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(`${this.url}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        // Never let Next's fetch cache answer a datastore read.
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new UpstashError(`Upstash request failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!res.ok) {
      let detail = "";
      try {
        detail = ((await res.json()) as { error?: string }).error ?? "";
      } catch {
        /* non-JSON error body */
      }
      throw new UpstashError(`Upstash responded ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
    }
    return res.json();
  }

  private async command(cmd: Command): Promise<unknown> {
    const body = (await this.post("", cmd)) as { result?: unknown; error?: string };
    if (body.error) throw new UpstashError(`Upstash error: ${body.error}`);
    return body.result ?? null;
  }

  /** MULTI/EXEC: all commands run atomically; returns one result per command. */
  private async transaction(cmds: Command[]): Promise<unknown[]> {
    const body = (await this.post("/multi-exec", cmds)) as { result?: unknown; error?: string }[];
    if (!Array.isArray(body)) throw new UpstashError("Upstash returned an unexpected transaction response");
    return body.map((item) => {
      if (item.error) throw new UpstashError(`Upstash error: ${item.error}`);
      return item.result ?? null;
    });
  }

  async get<T>(key: string): Promise<T | null> {
    return decode<T>(await this.command(["GET", key]));
  }

  async set(key: string, value: unknown, opts: KvSetOptions = {}): Promise<boolean> {
    const cmd: Command = ["SET", key, JSON.stringify(value) ?? "null"];
    if (opts.exSeconds !== undefined) cmd.push("EX", opts.exSeconds);
    if (opts.nx) cmd.push("NX");
    // SET ... NX answers null when the key already exists, "OK" otherwise.
    return (await this.command(cmd)) !== null;
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.command(["DEL", ...keys]);
  }

  async mget<T>(keys: string[]): Promise<(T | null)[]> {
    if (keys.length === 0) return [];
    const result = await this.command(["MGET", ...keys]);
    if (!Array.isArray(result)) throw new UpstashError("Upstash returned an unexpected MGET response");
    return result.map((raw) => decode<T>(raw));
  }

  async sadd(key: string, ...members: string[]): Promise<void> {
    if (members.length === 0) return;
    await this.command(["SADD", key, ...members]);
  }

  async srem(key: string, ...members: string[]): Promise<void> {
    if (members.length === 0) return;
    await this.command(["SREM", key, ...members]);
  }

  async smembers(key: string): Promise<string[]> {
    const result = await this.command(["SMEMBERS", key]);
    return Array.isArray(result) ? result.map(String) : [];
  }

  async incr(key: string, exSecondsOnCreate?: number): Promise<number> {
    if (exSecondsOnCreate === undefined) return Number(await this.command(["INCR", key]));
    // "SET key 0 EX ttl NX" only takes effect when the key is new, so the TTL is set exactly once
    // (on create) and, being in one transaction with INCR, a counter can never exist without it.
    const [, count] = await this.transaction([
      ["SET", key, "0", "EX", exSecondsOnCreate, "NX"],
      ["INCR", key],
    ]);
    return Number(count);
  }

  isPersistent(): boolean {
    return true;
  }
}
