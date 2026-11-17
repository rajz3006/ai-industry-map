// Shared test helpers: env juggling, a fake Upstash REST server, and the KV conformance suite
// that every backend must pass unchanged.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { Kv } from "../src/lib/store/kv.ts";

const env = process.env as Record<string, string | undefined>;

/** Sets (or, with undefined, removes) env vars and returns a function that restores the old values. */
export function setEnv(vars: Record<string, string | undefined>): () => void {
  const before: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(vars)) {
    before[key] = env[key];
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return () => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  };
}

/** A manually advanced clock for TTL tests. */
export function fakeClock(start = 1_700_000_000_000): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms) => void (t += ms) };
}

// --- fake Upstash --------------------------------------------------------------------------------

type Cmd = (string | number)[];
interface FakeEntry {
  str?: string;
  set?: Set<string>;
  exp?: number;
}
export interface FakeUpstash {
  url: string;
  token: string;
  /** Every request received, in order. */
  calls: { path: string; auth: string | undefined; body: unknown }[];
  /** When set, the next request is answered with this status and `{ error }` body. */
  failNext: { status: number; error: string } | null;
  close: () => Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (text += chunk));
    req.on("end", () => resolve(text));
    req.on("error", reject);
  });
}

/** Just enough Redis, spoken over Upstash's REST conventions, to back the conformance suite. */
export async function startFakeUpstash(now: () => number = Date.now): Promise<FakeUpstash> {
  const data = new Map<string, FakeEntry>();
  const token = "test-token";

  const live = (key: string): FakeEntry | undefined => {
    const entry = data.get(key);
    if (entry?.exp !== undefined && entry.exp <= now()) {
      data.delete(key);
      return undefined;
    }
    return entry;
  };

  const exec = (cmd: Cmd): unknown => {
    const [name, ...args] = cmd.map(String);
    switch (name.toUpperCase()) {
      case "GET":
        return live(args[0])?.str ?? null;
      case "MGET":
        return args.map((key) => live(key)?.str ?? null);
      case "SET": {
        const [key, value, ...flags] = args;
        const upper = flags.map((f) => f.toUpperCase());
        if (upper.includes("NX") && live(key)) return null;
        const entry: FakeEntry = { str: value };
        const ex = upper.indexOf("EX");
        if (ex !== -1) entry.exp = now() + Number(flags[ex + 1]) * 1000;
        data.set(key, entry);
        return "OK";
      }
      case "DEL": {
        let removed = 0;
        for (const key of args) if (data.delete(key)) removed += 1;
        return removed;
      }
      case "SADD": {
        const [key, ...members] = args;
        const entry = live(key) ?? {};
        entry.set ??= new Set<string>();
        for (const m of members) entry.set.add(m);
        data.set(key, entry);
        return members.length;
      }
      case "SREM": {
        const [key, ...members] = args;
        const entry = live(key);
        for (const m of members) entry?.set?.delete(m);
        if (entry?.set?.size === 0) data.delete(key);
        return members.length;
      }
      case "SMEMBERS":
        return Array.from(live(args[0])?.set ?? []);
      case "INCR": {
        const entry = live(args[0]) ?? {};
        const next = Number(entry.str ?? "0") + 1;
        entry.str = String(next);
        data.set(args[0], entry);
        return next;
      }
      default:
        throw new Error(`ERR unknown command '${name}'`);
    }
  };

  const fake: FakeUpstash = { url: "", token, calls: [], failNext: null, close: async () => undefined };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const body: unknown = JSON.parse(await readBody(req));
      const path = req.url ?? "";
      fake.calls.push({ path, auth: req.headers.authorization, body });
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (fake.failNext) {
        const { status, error } = fake.failNext;
        fake.failNext = null;
        return send(status, { error });
      }
      if (req.method !== "POST") return send(405, { error: "method not allowed" });
      if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "Unauthorized" });
      try {
        if (path === "/") return send(200, { result: exec(body as Cmd) });
        if (path === "/multi-exec") return send(200, (body as Cmd[]).map((cmd) => ({ result: exec(cmd) })));
        return send(404, { error: "not found" });
      } catch (err) {
        return send(400, { error: err instanceof Error ? err.message : String(err) });
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return fake;
}

// --- conformance suite ---------------------------------------------------------------------------

export interface KvHarness {
  kv: Kv;
  /** Moves the backend's clock forward. */
  advance: (ms: number) => void;
  cleanup: () => Promise<void>;
}

/** The behaviour every backend must share. Each case gets a fresh, empty store. */
export function runKvConformance(name: string, make: () => Promise<KvHarness>): void {
  const kvTest = (title: string, fn: (h: KvHarness) => Promise<void>) =>
    test(`${name}: ${title}`, async () => {
      const h = await make();
      try {
        await fn(h);
      } finally {
        await h.cleanup();
      }
    });

  kvTest("get returns null for a missing key", async ({ kv }) => {
    assert.equal(await kv.get("nope"), null);
  });

  kvTest("set/get round-trips JSON values", async ({ kv }) => {
    const value = { a: 1, b: "two", c: [true, null, { d: 3.5 }], e: "üñí \"quoted\"" };
    assert.equal(await kv.set("k", value), true);
    assert.deepEqual(await kv.get("k"), value);
    assert.equal(await kv.set("s", "plain string"), true);
    assert.equal(await kv.get("s"), "plain string");
    assert.equal(await kv.set("n", 42), true);
    assert.equal(await kv.get("n"), 42);
    assert.equal(await kv.set("f", false), true);
    assert.equal(await kv.get("f"), false);
    // A string that itself looks like JSON must come back as that string.
    assert.equal(await kv.set("j", "{\"x\":1}"), true);
    assert.equal(await kv.get("j"), "{\"x\":1}");
  });

  kvTest("set overwrites; returned values are copies", async ({ kv }) => {
    const value = { list: [1] };
    await kv.set("k", value);
    value.list.push(2);
    assert.deepEqual(await kv.get("k"), { list: [1] });
    const read = (await kv.get<{ list: number[] }>("k"))!;
    read.list.push(9);
    assert.deepEqual(await kv.get("k"), { list: [1] });
    await kv.set("k", "second");
    assert.equal(await kv.get("k"), "second");
  });

  kvTest("nx only writes when the key is absent", async ({ kv }) => {
    assert.equal(await kv.set("k", "first", { nx: true }), true);
    assert.equal(await kv.set("k", "second", { nx: true }), false);
    assert.equal(await kv.get("k"), "first");
  });

  kvTest("concurrent nx claims: exactly one wins", async ({ kv }) => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => kv.set("claim", `w${i}`, { nx: true })));
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await kv.get("claim"), `w${results.indexOf(true)}`);
  });

  kvTest("ttl: key is absent after exSeconds, and nx can claim it again", async ({ kv, advance }) => {
    await kv.set("k", "v", { exSeconds: 10 });
    advance(9_000);
    assert.equal(await kv.get("k"), "v");
    assert.equal(await kv.set("k", "other", { nx: true }), false);
    advance(1_500);
    assert.equal(await kv.get("k"), null);
    assert.deepEqual(await kv.mget(["k"]), [null]);
    assert.equal(await kv.set("k", "again", { nx: true, exSeconds: 10 }), true);
    assert.equal(await kv.get("k"), "again");
  });

  kvTest("set without ttl clears a previous ttl", async ({ kv, advance }) => {
    await kv.set("k", "short", { exSeconds: 5 });
    await kv.set("k", "forever");
    advance(60_000);
    assert.equal(await kv.get("k"), "forever");
  });

  kvTest("del removes keys and ignores missing ones", async ({ kv }) => {
    await kv.set("a", 1);
    await kv.set("b", 2);
    await kv.set("c", 3);
    await kv.del("a", "b", "missing");
    assert.deepEqual(await kv.mget(["a", "b", "c"]), [null, null, 3]);
    await kv.del();
    assert.equal(await kv.get("c"), 3);
  });

  kvTest("mget keeps order and reports gaps as null", async ({ kv }) => {
    await kv.set("a", { n: 1 });
    await kv.set("c", "three");
    assert.deepEqual(await kv.mget(["c", "b", "a", "c"]), ["three", null, { n: 1 }, "three"]);
    assert.deepEqual(await kv.mget([]), []);
  });

  kvTest("sets: sadd / srem / smembers", async ({ kv }) => {
    assert.deepEqual(await kv.smembers("s"), []);
    await kv.sadd("s", "a", "b");
    await kv.sadd("s", "b", "c");
    await kv.sadd("s");
    assert.deepEqual((await kv.smembers("s")).sort(), ["a", "b", "c"]);
    await kv.srem("s", "b", "zzz");
    await kv.srem("s");
    assert.deepEqual((await kv.smembers("s")).sort(), ["a", "c"]);
    await kv.srem("s", "a", "c");
    assert.deepEqual(await kv.smembers("s"), []);
    await kv.srem("never-existed", "x");
  });

  kvTest("incr counts from 1 and is atomic under concurrency", async ({ kv }) => {
    assert.equal(await kv.incr("n"), 1);
    assert.equal(await kv.incr("n"), 2);
    const results = await Promise.all(Array.from({ length: 20 }, () => kv.incr("n")));
    assert.deepEqual(
      [...results].sort((a, b) => a - b),
      Array.from({ length: 20 }, (_, i) => i + 3)
    );
    assert.equal(await kv.get("n"), 22);
  });

  kvTest("incr sets the ttl on create only, then the counter restarts", async ({ kv, advance }) => {
    assert.equal(await kv.incr("n", 10), 1);
    advance(6_000);
    // A later incr must not push the expiry out.
    assert.equal(await kv.incr("n", 10), 2);
    advance(3_000);
    assert.equal(await kv.incr("n", 10), 3);
    advance(1_500);
    assert.equal(await kv.get("n"), null);
    assert.equal(await kv.incr("n", 10), 1);
  });

  kvTest("del works on counters and sets", async ({ kv }) => {
    await kv.incr("n");
    await kv.sadd("s", "a");
    await kv.del("n", "s");
    assert.equal(await kv.get("n"), null);
    assert.deepEqual(await kv.smembers("s"), []);
    assert.equal(await kv.incr("n"), 1);
  });
}
