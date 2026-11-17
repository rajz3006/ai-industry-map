import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createQuoteService, ERROR_TTL_MS, MAX_EXTRA_PER_REQUEST, parseSymbolsParam } from "../src/lib/quoteSnapshot.ts";
import type { QuoteMap } from "../src/lib/quoteSnapshot.ts";
import { createSharedCache, getOrLoad, invalidate, newSharedCacheState } from "../src/lib/sharedCache.ts";
import type { SharedCache, SharedCacheOptions } from "../src/lib/sharedCache.ts";
import type { Kv } from "../src/lib/store/kv.ts";
import { setKvForTests } from "../src/lib/store/kv.ts";
import { MemoryKv } from "../src/lib/store/memoryKv.ts";
import { fakeClock } from "./helpers.ts";

let clock: ReturnType<typeof fakeClock>;
let kv: Kv;
let warnings: unknown[][];
const realWarn = console.warn;

/** Lets every pending promise continuation and timer-free callback run. */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
/** Fake sleep: advances the shared clock and yields, so "another instance" can make progress. */
const fakeSleep = async (ms: number) => {
  clock.advance(ms);
  await tick();
};

/** One simulated server instance: its own L1 / in-flight state, the shared `kv`. */
function instance(opts: SharedCacheOptions = {}): SharedCache {
  return createSharedCache({ kv: () => kv, now: clock.now, sleep: fakeSleep, ...opts });
}

function counter<T>(make: (n: number) => T | Promise<T>) {
  const fn = Object.assign(
    async () => {
      fn.calls += 1;
      return make(fn.calls);
    },
    { calls: 0 }
  );
  return fn;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A KV whose every operation rejects, counting how often it was touched. */
function brokenKv(): Kv & { touched: number } {
  const fail = async (): Promise<never> => {
    broken.touched += 1;
    throw new Error("kv down");
  };
  const broken = {
    touched: 0,
    get: fail,
    set: fail,
    del: fail,
    mget: fail,
    sadd: fail,
    srem: fail,
    smembers: fail,
    incr: fail,
    isPersistent: () => true,
  };
  return broken as unknown as Kv & { touched: number };
}

beforeEach(() => {
  clock = fakeClock();
  kv = new MemoryKv({ now: clock.now });
  warnings = [];
  console.warn = (...args: unknown[]) => void warnings.push(args);
});
afterEach(() => {
  console.warn = realWarn;
  setKvForTests(null);
});

// --- TTL / layers -------------------------------------------------------------------------------

test("sharedCache: serves the cached value until the ttl passes, then reloads", async () => {
  const cache = instance();
  const load = counter((n) => `v${n}`);

  const first = await cache.getOrLoad("k", 60_000, load);
  assert.deepEqual(first, { value: "v1", asOf: clock.now() });

  clock.advance(59_999);
  assert.deepEqual(await cache.getOrLoad("k", 60_000, load), first, "still inside the ttl");
  assert.equal(load.calls, 1);

  clock.advance(1);
  const second = await cache.getOrLoad("k", 60_000, load);
  assert.equal(second.value, "v2");
  assert.equal(second.asOf, clock.now());
  assert.equal(load.calls, 2);
});

test("sharedCache: an L1 hit does not touch the KV; a second instance is served from the KV", async () => {
  const a = instance();
  const load = counter(() => ({ price: 1 }));
  const first = await a.getOrLoad("k", 60_000, load);

  // L1: swap in a KV that would throw if it were used for the data.
  const realKv = kv;
  const broken = brokenKv();
  kv = broken;
  assert.deepEqual(await a.getOrLoad("k", 60_000, load), first);
  assert.equal(broken.touched, 0, "L1 hit inside the generation re-check window needs no KV call");
  kv = realKv;

  // KV: a fresh instance has an empty L1 and must not call upstream again.
  clock.advance(10_000);
  const b = instance();
  const fromKv = await b.getOrLoad("k", 60_000, load);
  assert.deepEqual(fromKv, first, "same value and the ORIGINAL asOf, not the time of the KV read");
  assert.equal(load.calls, 1);

  // …and now b has it in L1 too.
  kv = brokenKv();
  assert.deepEqual(await b.getOrLoad("k", 60_000, load), first);
  assert.equal(load.calls, 1);
});

test("sharedCache: the KV copy expires with the ttl", async () => {
  const a = instance();
  const load = counter((n) => n);
  await a.getOrLoad("k", 60_000, load);
  clock.advance(60_000);
  assert.equal(await kv.get("cache:k@0"), null);
  assert.equal((await instance().getOrLoad("k", 60_000, load)).value, 2);
});

test("sharedCache: freshness uses the ttl passed NOW, so a shortened interval applies at once", async () => {
  const a = instance();
  const load = counter((n) => n);
  await a.getOrLoad("k", 3_600_000, load); // cached under a 60-minute interval
  clock.advance(90_000);
  assert.equal((await a.getOrLoad("k", 3_600_000, load)).value, 1);
  // Admin drops the interval to 1 minute: the 90 s old value is stale for L1 and for the KV.
  assert.equal((await a.getOrLoad("k", 60_000, load)).value, 2);
  clock.advance(90_000);
  assert.equal((await instance().getOrLoad("k", 60_000, load)).value, 3, "a KV entry is judged the same way");
});

test("sharedCache: ttlMsFor shortens the life of a degraded value; 0 means do not cache", async () => {
  const a = instance();
  const load = counter((n) => ({ n, degraded: n === 1 }));
  const opts = { ttlMsFor: (v: { degraded: boolean }) => (v.degraded ? 15_000 : undefined) };

  await a.getOrLoad("k", 300_000, load, opts);
  clock.advance(14_999);
  assert.equal((await a.getOrLoad("k", 300_000, load, opts)).value.n, 1);
  clock.advance(1);
  assert.equal((await instance().getOrLoad("k", 300_000, load, opts)).value.n, 2, "expired in the KV as well");
  clock.advance(299_999);
  assert.equal((await a.getOrLoad("k", 300_000, load, opts)).value.n, 2, "a healthy value keeps the full ttl");

  const never = counter((n) => n);
  const b = instance();
  assert.equal((await b.getOrLoad("n", 60_000, never, { ttlMsFor: () => 0 })).value, 1);
  assert.equal((await b.getOrLoad("n", 60_000, never, { ttlMsFor: () => 0 })).value, 2);
  assert.equal(await kv.get("cache:n@0"), null);
});

test("sharedCache: { kv: false } keeps a value in L1 only (non-JSON values survive)", async () => {
  const a = instance();
  const load = counter(() => new Map([["x", 1]]));
  const first = await a.getOrLoad("bars", 60_000, load, { kv: false });
  assert.ok(first.value instanceof Map);
  assert.equal((await a.getOrLoad("bars", 60_000, load, { kv: false })).value, first.value);
  assert.equal(load.calls, 1);
  assert.equal(await kv.get("cache:bars@0"), null);
  assert.equal(await kv.get("cache-lock:bars@0"), null);
  await instance().getOrLoad("bars", 60_000, load, { kv: false });
  assert.equal(load.calls, 2, "other instances load their own copy");
});

test("sharedCache: a value larger than maxKvBytes stays in L1 and is not written to the KV", async () => {
  const a = instance({ maxKvBytes: 100 });
  const load = counter(() => "x".repeat(500));
  await a.getOrLoad("big", 60_000, load);
  await a.getOrLoad("big", 60_000, load);
  assert.equal(load.calls, 1);
  assert.equal(await kv.get("cache:big@0"), null);
  assert.equal(await kv.get("cache-lock:big@0"), null, "lock released");
});

// --- de-duplication -----------------------------------------------------------------------------

test("sharedCache: N concurrent callers in one process share one load", async () => {
  const cache = instance();
  const gate = deferred<string>();
  const load = counter(() => gate.promise);

  const calls = Array.from({ length: 50 }, () => cache.getOrLoad("k", 60_000, load));
  await tick();
  gate.resolve("once");
  const results = await Promise.all(calls);

  assert.equal(load.calls, 1);
  assert.ok(results.every((r) => r.value === "once" && r.asOf === results[0].asOf));
  assert.equal((await cache.getOrLoad("k", 60_000, load)).value, "once");
  assert.equal(load.calls, 1);
});

test("sharedCache: two instances sharing one KV → the loader runs once (lock), the loser gets the winner's value", async () => {
  const a = instance();
  const b = instance();
  const gate = deferred<string>();
  const loadA = counter(() => gate.promise);
  const loadB = counter(() => "from-b");

  const pa = a.getOrLoad("k", 60_000, loadA);
  await tick();
  assert.equal(loadA.calls, 1);
  assert.notEqual(await kv.get("cache-lock:k@0"), null, "the winner holds the lock while loading");

  const pb = b.getOrLoad("k", 60_000, loadB); // loses the lock → polls
  await tick();
  await tick();
  gate.resolve("from-a");

  const [ra, rb] = await Promise.all([pa, pb]);
  assert.equal(ra.value, "from-a");
  assert.deepEqual(rb, ra);
  assert.equal(loadB.calls, 0);
  assert.equal(await kv.get("cache-lock:k@0"), null, "lock released after the load");
});

test("sharedCache: a loser never hangs — after the bounded wait it loads for itself", async () => {
  const a = instance();
  const b = instance({ lockWaitMs: 2_000, pollMs: 250 });
  const never = deferred<string>(); // the winner's upstream call never returns
  void a.getOrLoad("k", 60_000, () => never.promise);
  await tick();

  const started = clock.now();
  const loadB = counter(() => "from-b");
  const rb = await b.getOrLoad("k", 60_000, loadB);
  assert.equal(rb.value, "from-b");
  assert.equal(loadB.calls, 1);
  assert.equal(clock.now() - started, 2_000, "waited exactly lockWaitMs");
});

test("sharedCache: when the winner's load fails, a waiting instance takes over the lock and loads", async () => {
  const a = instance();
  const b = instance();
  const gate = deferred<string>();
  const pa = a.getOrLoad("k", 60_000, () => gate.promise);
  await tick();

  const loadB = counter(() => "from-b");
  const pb = b.getOrLoad("k", 60_000, loadB);
  await tick();
  gate.reject(new Error("upstream 500"));

  await assert.rejects(pa, /upstream 500/);
  assert.equal((await pb).value, "from-b");
  assert.equal(loadB.calls, 1);
  assert.equal(await kv.get("cache-lock:k@0"), null);
});

// --- failures -----------------------------------------------------------------------------------

test("sharedCache: a failed load is not cached, reaches the concurrent callers, and the next call retries", async () => {
  const cache = instance();
  let fail = true;
  const load = counter((n) => {
    if (fail) throw new Error("boom");
    return `ok${n}`;
  });

  const results = await Promise.allSettled([cache.getOrLoad("k", 60_000, load), cache.getOrLoad("k", 60_000, load)]);
  assert.deepEqual(results.map((r) => r.status), ["rejected", "rejected"]);
  assert.equal(load.calls, 1);
  assert.equal(await kv.get("cache:k@0"), null);
  assert.equal(await kv.get("cache-lock:k@0"), null, "lock released on failure");

  fail = false;
  assert.equal((await cache.getOrLoad("k", 60_000, load)).value, "ok2");
  assert.equal((await cache.getOrLoad("k", 60_000, load)).value, "ok2");
  assert.equal(load.calls, 2);
});

test("sharedCache: a throwing KV degrades to L1 + loader, warns once, and is left alone for kvRetryMs", async () => {
  const broken = brokenKv();
  kv = broken;
  const cache = instance({ kvRetryMs: 30_000 });
  const load = counter((n) => n);

  assert.equal((await cache.getOrLoad("a", 60_000, load)).value, 1);
  assert.equal((await cache.getOrLoad("a", 60_000, load)).value, 1, "L1 still works");
  assert.equal((await cache.getOrLoad("b", 60_000, load)).value, 2);
  await cache.invalidate("b"); // must not throw either
  assert.equal((await cache.getOrLoad("b", 60_000, load)).value, 3);
  assert.equal(warnings.length, 1, "logged once");
  assert.equal(broken.touched, 1, "the dead KV is not retried on every call");

  // Once the store is back (after the retry window) it is used again.
  kv = new MemoryKv({ now: clock.now });
  clock.advance(30_000);
  await cache.getOrLoad("c", 60_000, load);
  assert.notEqual(await kv.get("cache:c@0"), null);
  assert.equal(warnings.length, 1);
});

test("sharedCache: a KV that dies mid-load (after the lock) still returns the loaded value", async () => {
  const real = kv;
  let dead = false;
  const flaky = new Proxy(real, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function" || prop === "isPersistent") return value;
      return (...args: unknown[]) => {
        if (dead) return Promise.reject(new Error("kv died"));
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const cache = createSharedCache({ kv: () => flaky, now: clock.now, sleep: fakeSleep });
  const result = await cache.getOrLoad("k", 60_000, async () => {
    dead = true;
    return "loaded";
  });
  assert.equal(result.value, "loaded");
  assert.equal((await cache.getOrLoad("k", 60_000, async () => "again")).value, "loaded", "kept in L1");
});

// --- invalidation -------------------------------------------------------------------------------

test("sharedCache: invalidate(prefix) drops the key and everything under it, nothing else", async () => {
  const cache = instance();
  const load = counter((n) => n);
  await cache.getOrLoad("quotes:u:0", 60_000, load); // 1
  await cache.getOrLoad("quotes:x:IBM", 60_000, load); // 2
  await cache.getOrLoad("quotesish", 60_000, load); // 3
  await cache.getOrLoad("candles:IBM", 60_000, load); // 4

  await cache.invalidate("quotes");
  assert.equal((await cache.getOrLoad("quotes:u:0", 60_000, load)).value, 5);
  assert.equal((await cache.getOrLoad("quotes:x:IBM", 60_000, load)).value, 6);
  assert.equal((await cache.getOrLoad("quotesish", 60_000, load)).value, 3, "not under `quotes:`");
  assert.equal((await cache.getOrLoad("candles:IBM", 60_000, load)).value, 4);

  await cache.invalidate("quotes:x:IBM"); // exact key
  assert.equal((await cache.getOrLoad("quotes:x:IBM", 60_000, load)).value, 7);
  assert.equal((await cache.getOrLoad("quotes:u:0", 60_000, load)).value, 5);
});

test("sharedCache: invalidate reaches other instances when they re-check the generation", async () => {
  const a = instance({ genCheckMs: 30_000 });
  const b = instance({ genCheckMs: 30_000 });
  const load = counter((n) => n);
  await a.getOrLoad("quotes:u", 300_000, load);
  assert.equal((await b.getOrLoad("quotes:u", 300_000, load)).value, 1);

  await a.invalidate("quotes");
  assert.equal((await a.getOrLoad("quotes:u", 300_000, load)).value, 2, "the invalidating instance switches at once");

  clock.advance(29_999);
  assert.equal((await b.getOrLoad("quotes:u", 300_000, load)).value, 1, "b has not re-checked yet");
  clock.advance(1);
  assert.equal((await b.getOrLoad("quotes:u", 300_000, load)).value, 2, "b picks up the new generation and a's reload");
  assert.equal(load.calls, 2);

  // A brand-new instance never sees the pre-invalidation value.
  assert.equal((await instance().getOrLoad("quotes:u", 300_000, load)).value, 2);
});

test("sharedCache: a load that was in flight when invalidate() ran is not served afterwards", async () => {
  const cache = instance();
  const gate = deferred<string>();
  const stale = cache.getOrLoad("quotes:u", 60_000, () => gate.promise);
  await tick();
  await cache.invalidate("quotes");
  const fresh = cache.getOrLoad("quotes:u", 60_000, async () => "fresh");
  gate.resolve("stale");
  assert.equal((await stale).value, "stale", "the original caller still gets its answer");
  assert.equal((await fresh).value, "fresh");
  assert.equal((await cache.getOrLoad("quotes:u", 60_000, async () => "x")).value, "fresh");
});

test("sharedCache: the module-level getOrLoad/invalidate use getKv() and one shared state", async () => {
  setKvForTests(kv);
  const key = `default-instance-${Math.random().toString(36).slice(2)}`;
  const load = counter((n) => n);
  assert.equal((await getOrLoad(key, 60_000, load)).value, 1);
  assert.equal((await getOrLoad(key, 60_000, load)).value, 1);
  assert.notEqual(await kv.get(`cache:${key}@0`), null);
  await invalidate(key);
  assert.equal((await getOrLoad(key, 60_000, load)).value, 2);
  assert.equal(await kv.get(`cache-gen:${key}`), 1);
  assert.ok(newSharedCacheState().l1.size === 0);
});

// --- quote snapshot: upstream calls are bounded by the interval, not by the users ---------------

const UNIVERSE = ["AAPL", "MSFT", "NVDA", "AMD", "TSM", "BRK.B"];

function quoteHarness(over: { chunkSize?: number; failing?: () => boolean; budget?: number } = {}) {
  const upstream: string[][] = [];
  let ttl = 300_000;
  let budget = over.budget ?? 1_000;
  const fetchQuotes = async (symbols: string[]): Promise<QuoteMap> => {
    upstream.push(symbols);
    await tick(); // a real fetch is asynchronous: concurrent requests overlap it
    return Object.fromEntries(
      symbols.map((s) => [
        s,
        over.failing?.() || s.startsWith("ZZ")
          ? { error: "No quote data returned for symbol" }
          : { price: upstream.length, change: 0, changePercent: 0, high: 1, low: 1, open: 1, prevClose: 1, timestamp: 1 },
      ])
    );
  };
  const serviceFor = (cache: SharedCache) =>
    createQuoteService({
      cache,
      fetchQuotes,
      universe: () => UNIVERSE,
      chunkSize: () => over.chunkSize ?? 1_000,
      ttlMs: async () => ttl,
      allowExtraLoad: async () => budget-- > 0,
      now: clock.now,
    });
  return { upstream, serviceFor, setTtl: (ms: number) => void (ttl = ms) };
}

test("quotes: 200 requests from 2 instances inside one interval → 1 upstream call; next interval → 1 more", async () => {
  const h = quoteHarness();
  const a = h.serviceFor(instance());
  const b = h.serviceFor(instance());
  const subsets = [["AAPL"], ["MSFT", "NVDA"], UNIVERSE, ["BRK.B", "AAPL"]];

  // A burst of concurrent "users" on both instances, each asking for a different subset.
  const burst = await Promise.all(
    Array.from({ length: 100 }, (_, i) => (i % 2 ? a : b).getQuotes(subsets[i % subsets.length]))
  );
  assert.equal(h.upstream.length, 1, "one upstream call for the whole burst");
  assert.deepEqual(h.upstream[0], UNIVERSE, "…and it fetched the whole universe, not a user's subset");
  const asOf = burst[0].asOf;
  assert.ok(burst.every((r) => r.asOf === asOf));
  assert.deepEqual(Object.keys(burst[2].body), UNIVERSE);
  assert.deepEqual(Object.keys(burst[3].body), ["BRK.B", "AAPL"], "request order preserved");

  // Polling at any rate for the rest of the interval costs nothing upstream.
  for (let i = 0; i < 100; i++) {
    clock.advance(2_900);
    const r = await (i % 2 ? a : b).getQuotes(subsets[i % subsets.length]);
    assert.equal(r.asOf, asOf);
  }
  assert.equal(h.upstream.length, 1);

  clock.advance(10_000); // 300 s since the load
  const next = await Promise.all([a.getQuotes(["AAPL"]), b.getQuotes(["NVDA"]), a.getQuotes(UNIVERSE)]);
  assert.equal(h.upstream.length, 2, "the next interval costs exactly one more call");
  assert.ok(next.every((r) => r.asOf === clock.now()));
});

test("quotes: a changed interval applies without a restart, and invalidate() forces a refetch", async () => {
  const h = quoteHarness();
  const svc = h.serviceFor(instance());
  await svc.getQuotes(["AAPL"]);
  clock.advance(90_000);
  await svc.getQuotes(["AAPL"]);
  assert.equal(h.upstream.length, 1);

  h.setTtl(60_000); // admin: 5 min → 1 min
  await svc.getQuotes(["AAPL"]);
  assert.equal(h.upstream.length, 2, "the 90 s old snapshot is stale under the new interval");

  await svc.getQuotes(["MSFT"]);
  assert.equal(h.upstream.length, 2);
  await svc.invalidate(); // admin "Refresh now"
  const refreshed = await svc.getQuotes(["MSFT"]);
  assert.equal(h.upstream.length, 3);
  assert.equal(refreshed.asOf, clock.now());
});

test("quotes: a mostly-failed snapshot is kept only briefly instead of a whole interval", async () => {
  let failing = true;
  const h = quoteHarness({ failing: () => failing });
  const svc = h.serviceFor(instance());

  const bad = await svc.getQuotes(["AAPL"]);
  assert.ok("error" in bad.body.AAPL);
  await Promise.all(Array.from({ length: 20 }, () => svc.getQuotes(UNIVERSE)));
  assert.equal(h.upstream.length, 1, "still bounded during an outage: no retry storm");

  failing = false;
  clock.advance(ERROR_TTL_MS);
  const good = await svc.getQuotes(["AAPL"]);
  assert.ok("price" in good.body.AAPL, "recovered after the short error ttl, not after 5 minutes");
  assert.equal(h.upstream.length, 2);
});

test("quotes: symbols outside the universe are validated, capped per request, cached and budgeted", async () => {
  const h = quoteHarness({ budget: 3 });
  const svc = h.serviceFor(instance());

  const r = await svc.getQuotes(["AAPL", "IBM", "bad symbol!", "ZZTOP", "E1", "E2", "E3", "E4", "E5"]);
  assert.deepEqual(r.body["bad symbol!"], { error: "Invalid symbol" });
  const overCap = Object.values(r.body).filter((q) => "error" in q && /Too many symbols/.test(q.error));
  assert.equal(overCap.length, 7 - MAX_EXTRA_PER_REQUEST, "only MAX_EXTRA_PER_REQUEST extras are considered");
  const limited = Object.values(r.body).filter((q) => "error" in q && /temporarily limited/.test(q.error));
  assert.equal(limited.length, MAX_EXTRA_PER_REQUEST - 3, "the app-wide budget stops the rest");
  // 1 universe snapshot + 3 budgeted single-symbol lookups — nothing else went upstream.
  assert.equal(h.upstream.length, 4);
  assert.ok("price" in r.body.AAPL);

  // Repeats of the looked-up extras are served from the per-symbol cache — including a cached
  // "no data" answer, so an invented symbol cannot be used to hit upstream again and again.
  const lookedUp = ["IBM", "ZZTOP", "E1", "E2", "E3"].filter((s) => {
    const q = r.body[s];
    return !("error" in q) || !/temporarily limited/.test(q.error);
  });
  assert.equal(lookedUp.length, 3);
  await svc.getQuotes(lookedUp);
  await svc.getQuotes(lookedUp);
  assert.equal(h.upstream.length, 4);

  assert.deepEqual(parseSymbolsParam(" aapl, msft,,AAPL "), ["AAPL", "MSFT"]);
  assert.equal(parseSymbolsParam(Array.from({ length: 300 }, (_, i) => `S${i}`).join(",")).length, 100);
});

test("quotes: a chunked universe costs one call per touched chunk per interval", async () => {
  const h = quoteHarness({ chunkSize: 4 });
  const svc = h.serviceFor(instance());
  await Promise.all(Array.from({ length: 30 }, () => svc.getQuotes(["AAPL"])));
  assert.deepEqual(h.upstream, [UNIVERSE.slice(0, 4)]);
  await Promise.all(Array.from({ length: 30 }, () => svc.getQuotes(UNIVERSE)));
  assert.deepEqual(h.upstream, [UNIVERSE.slice(0, 4), UNIVERSE.slice(4)]);
});
