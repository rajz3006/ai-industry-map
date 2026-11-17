// Phase 3 hardening: the pieces that are testable without Next — bounded caches, the symbol
// allow-list, what an upstream error may say to a client, request-body and path rules.

import assert from "node:assert/strict";
import { test } from "node:test";
import { allUSSymbols } from "../src/data/tickers.ts";
import { AUTH_BODY_MAX_BYTES, hasJsonContentType, readJsonBody } from "../src/lib/auth/body.ts";
import { canonicalPath, isAdminOnlyPath, isPublicNextAsset, isTraversalPath } from "../src/lib/auth/paths.ts";
import { BoundedTtlCache, RateGateBusyError, RollingRateGate } from "../src/lib/bounded.ts";
import { publicErrorMessage } from "../src/lib/safeError.ts";
import {
  isServedSymbol,
  parseSymbolBatch,
  servedSymbolCount,
  servedSymbolOrNull,
} from "../src/lib/servedSymbols.ts";
import { createSharedCache, newSharedCacheState } from "../src/lib/sharedCache.ts";
import { MemoryKv } from "../src/lib/store/memoryKv.ts";
import { fakeClock } from "./helpers.ts";

// --- bounded TTL cache ---------------------------------------------------------------------------

test("BoundedTtlCache: never exceeds maxEntries; evicts expired first, then oldest", () => {
  const clock = fakeClock();
  const cache = new BoundedTtlCache({ maxEntries: 3, sweepEvery: 1000, now: clock.now });
  cache.set("a", 1, 10_000);
  cache.set("b", 2, 100); // expires soon
  cache.set("c", 3, 10_000);
  assert.equal(cache.size, 3);
  clock.advance(200);
  cache.set("d", 4, 10_000); // full → the expired "b" goes, not the oldest live "a"
  assert.equal(cache.size, 3);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);
  cache.set("e", 5, 10_000); // full, nothing expired → oldest ("a") goes
  assert.equal(cache.size, 3);
  assert.equal(cache.get("a"), undefined);
  assert.deepEqual([cache.get("c"), cache.get("d"), cache.get("e")], [3, 4, 5]);

  // Hammering it with distinct keys (the "arbitrary symbols" attack) cannot grow it.
  for (let i = 0; i < 10_000; i++) cache.set(`junk:${i}`, i, 60_000);
  assert.equal(cache.size, 3);
});

test("BoundedTtlCache: get honours the TTL, re-setting refreshes recency, expired entries are swept opportunistically", () => {
  const clock = fakeClock();
  const cache = new BoundedTtlCache({ maxEntries: 100, sweepEvery: 4, now: clock.now });
  cache.set("k", "v", 1_000);
  assert.equal(cache.get<string>("k"), "v");
  clock.advance(1_001);
  assert.equal(cache.get("k"), undefined);
  assert.equal(cache.size, 0, "an expired hit is dropped");

  cache.set("x1", 1, 100);
  cache.set("x2", 2, 100);
  cache.set("x3", 3, 100);
  clock.advance(500);
  assert.equal(cache.size, 3, "expired but not yet swept");
  cache.set("y", 4, 10_000); // 4th write since the last sweep point → sweep runs
  cache.set("z1", 5, 10_000);
  cache.set("z2", 5, 10_000);
  cache.set("z3", 5, 10_000);
  assert.equal(cache.get("x1"), undefined);
  assert.ok(cache.size <= 4, `swept (size ${cache.size})`);

  const lru = new BoundedTtlCache({ maxEntries: 2, now: clock.now });
  lru.set("old", 1, 10_000);
  lru.set("new", 2, 10_000);
  lru.set("old", 11, 10_000); // refreshed → now the newest
  lru.set("third", 3, 10_000);
  assert.equal(lru.get("old"), 11);
  assert.equal(lru.get("new"), undefined);
});

// --- rolling rate gate ---------------------------------------------------------------------------

test("RollingRateGate: excess callers fail fast once maxWaiters are already queued", async () => {
  const clock = fakeClock();
  const sleepers: (() => void)[] = [];
  const gate = new RollingRateGate({
    limit: 2,
    windowMs: 60_000,
    maxWaiters: 3,
    now: clock.now,
    sleep: () => new Promise<void>((resolve) => sleepers.push(resolve)),
  });
  await gate.acquire();
  await gate.acquire(); // window is now full

  const waiting = [gate.acquire(), gate.acquire(), gate.acquire()];
  assert.equal(gate.waiting, 3);
  // The 4th waiter is refused immediately instead of queueing forever.
  await assert.rejects(gate.acquire(), RateGateBusyError);
  await assert.rejects(gate.acquire(), RateGateBusyError);
  assert.equal(gate.waiting, 3);

  // When the window rolls over the queued callers get their slots (two per window).
  clock.advance(60_001);
  sleepers.splice(0).forEach((wake) => wake());
  await Promise.all(waiting.slice(0, 2));
  assert.equal(gate.waiting, 1);
  clock.advance(60_001);
  sleepers.splice(0).forEach((wake) => wake());
  await waiting[2];
  assert.equal(gate.waiting, 0);
  // With the queue drained, new callers are accepted again.
  await gate.acquire();
});

// --- shared cache generation map -----------------------------------------------------------------

test("sharedCache: the invalidation-counter map stays bounded however many distinct keys pass through", async () => {
  const state = newSharedCacheState();
  const kv = new MemoryKv();
  const cache = createSharedCache({ kv: () => kv, state, maxGens: 50, maxEntries: 20 });
  await cache.invalidate("quotes"); // a real invalidation must survive pruning
  for (let i = 0; i < 2_000; i++) {
    await cache.getOrLoad(`candles:JUNK${i}:1D`, 60_000, async () => i);
  }
  assert.ok(state.gens.size <= 60, `gens.size = ${state.gens.size}`);
  assert.ok(state.l1.size <= 20, `l1.size = ${state.l1.size}`);
  const quotesGen = state.gens.get("quotes");
  assert.ok(quotesGen && quotesGen.local === 1 && quotesGen.kv === 1, "invalidated prefix is kept");
  // And the cache still works after pruning.
  let loads = 0;
  const load = async () => ++loads;
  assert.equal((await cache.getOrLoad("candles:NVDA:1D", 60_000, load)).value, 1);
  assert.equal((await cache.getOrLoad("candles:NVDA:1D", 60_000, load)).value, 1);
  assert.equal(loads, 1);
});

// --- symbol allow-list ---------------------------------------------------------------------------

test("served symbols: exactly the tracked US universe, case-insensitive; everything else is refused", () => {
  assert.ok(allUSSymbols.length > 50);
  assert.equal(servedSymbolCount(), new Set(allUSSymbols).size);
  for (const s of allUSSymbols) assert.equal(isServedSymbol(s), true, s);
  assert.equal(isServedSymbol("nvda"), true);
  assert.equal(servedSymbolOrNull("  nvda "), "NVDA");

  for (const junk of ["ZZZZ", "AAAAAAAAAAAA", "NVDA1", "NVDA,MSFT", "../etc", "", "   ", "9984.T", "005930.KS", "N V D A", "NVDA\u0000", null, undefined, 7, {}]) {
    assert.equal(isServedSymbol(junk), false, String(junk));
  }
  assert.equal(servedSymbolOrNull("ZZZZ"), null);
  assert.equal(servedSymbolOrNull(null), null);
  assert.equal(servedSymbolOrNull(""), null);
});

test("parseSymbolBatch: served vs rejected, de-duplicated, capped", () => {
  const batch = parseSymbolBatch(" nvda, MSFT ,nvda,JUNK1,,zzzz ", 20);
  assert.deepEqual(batch.served, ["NVDA", "MSFT"]);
  assert.deepEqual(batch.rejected, ["JUNK1", "ZZZZ"]);
  assert.equal(batch.tooMany, false);

  const many = Array.from({ length: 100 }, (_, i) => `JUNK${i}`).join(",");
  const capped = parseSymbolBatch(many, 20);
  assert.equal(capped.tooMany, true);
  assert.equal(capped.served.length, 0);
  assert.equal(capped.rejected.length, 20, "nothing beyond the cap is even considered");

  const exact = parseSymbolBatch(allUSSymbols.slice(0, 8).join(","), 8);
  assert.equal(exact.tooMany, false);
  assert.equal(exact.served.length, 8);
  assert.deepEqual(parseSymbolBatch("", 20), { served: [], rejected: [], tooMany: false });
});

// --- error text that may reach a client ----------------------------------------------------------

function named(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

test("publicErrorMessage: only this app's own provider errors pass, and never with a URL or credential", () => {
  const FALLBACK = "Unknown error";
  assert.equal(publicErrorMessage(named("FinnhubError", "Finnhub request failed (429) for /quote"), FALLBACK), "Finnhub request failed (429) for /quote");
  assert.equal(
    publicErrorMessage(named("AlpacaError", "ALPACA_API_KEY/ALPACA_SECRET_KEY are not configured on the server."), FALLBACK),
    "ALPACA_API_KEY/ALPACA_SECRET_KEY are not configured on the server."
  );
  assert.equal(publicErrorMessage(named("FmpError", "FMP daily call budget used up (free plan: 250/day)."), FALLBACK), "FMP daily call budget used up (free plan: 250/day).");

  // Arbitrary errors (fetch failures, JSON parse errors quoting the body…) never pass.
  assert.equal(publicErrorMessage(new Error("fetch failed: https://finnhub.io/api/v1/quote?symbol=X&token=SECRETKEY"), FALLBACK), FALLBACK);
  assert.equal(publicErrorMessage(new TypeError("Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON"), FALLBACK), FALLBACK);
  assert.equal(publicErrorMessage("a string", FALLBACK), FALLBACK);
  assert.equal(publicErrorMessage(null, FALLBACK), FALLBACK);

  // Even a provider error is dropped if it looks like it carries a URL, query string or key.
  for (const leaky of [
    "Alpha Vantage notice for X: We have detected your API key as ABCD1234 and our standard API rate limit is 25 requests per day. https://www.alphavantage.co/premium/",
    "request to https://www.alphavantage.co/query?function=EARNINGS&symbol=X&apikey=ABCD1234 failed",
    "failed for /quote?symbol=X&token=abc",
    "upstream said: apikey ABCD1234 is invalid",
    "Authorization: Bearer abc",
    "x".repeat(1000),
    "",
  ]) {
    assert.equal(publicErrorMessage(named("AlphaVantageError", leaky), FALLBACK), FALLBACK, leaky.slice(0, 40));
  }
});

test("alphavantage: an upstream notice quoting the API key never ends up in the error message", async () => {
  const { fetchEarningsHistory, AlphaVantageError } = await import("../src/lib/alphavantage.ts");
  const KEY = "SUPERSECRETKEY123";
  const env = process.env as Record<string, string | undefined>;
  const beforeKey = env.ALPHA_VANTAGE_API_KEY;
  const realFetch = globalThis.fetch;
  env.ALPHA_VANTAGE_API_KEY = KEY;
  try {
    const notices: Record<string, unknown>[] = [
      { Information: `We have detected your API key as ${KEY} and our standard API rate limit is 25 requests per day.` },
      { Note: `Thank you for using Alpha Vantage! Your key ${KEY} …` },
    ];
    for (const body of notices) {
      globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
      await assert.rejects(fetchEarningsHistory("NVDA"), (err: unknown) => {
        assert.ok(err instanceof AlphaVantageError);
        assert.equal(err.message.includes(KEY), false);
        assert.equal(err.rateLimited, true);
        return true;
      });
    }
    // A network error whose message quotes the request URL (with apikey=) is replaced too.
    globalThis.fetch = (async (url: unknown) => {
      throw new TypeError(`fetch failed: ${String(url)}`);
    }) as typeof fetch;
    await assert.rejects(fetchEarningsHistory("NVDA"), (err: unknown) => {
      assert.ok(err instanceof AlphaVantageError);
      assert.equal(err.message.includes(KEY), false);
      assert.equal(/apikey|https?:/i.test(err.message), false);
      return true;
    });
    // Non-JSON body: the parse error (which can quote the body) is replaced.
    globalThis.fetch = (async () => new Response(`<html>${KEY}</html>`, { status: 200 })) as typeof fetch;
    await assert.rejects(fetchEarningsHistory("NVDA"), (err: unknown) => err instanceof AlphaVantageError && !err.message.includes(KEY));
  } finally {
    globalThis.fetch = realFetch;
    if (beforeKey === undefined) delete env.ALPHA_VANTAGE_API_KEY;
    else env.ALPHA_VANTAGE_API_KEY = beforeKey;
  }
});

// --- request bodies ------------------------------------------------------------------------------

test("hasJsonContentType: application/json only (parameters allowed)", () => {
  const h = (value?: string) => new Headers(value === undefined ? {} : { "content-type": value });
  for (const ok of ["application/json", "application/json; charset=utf-8", "Application/JSON", " application/json ;charset=UTF-8"]) {
    assert.equal(hasJsonContentType(h(ok)), true, ok);
  }
  // Everything a cross-site HTML form (or a preflight-free fetch) can send is refused.
  for (const bad of [undefined, "", "text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "application/jsonp", "text/json", "application/json-patch+json"]) {
    assert.equal(hasJsonContentType(h(bad)), false, String(bad));
  }
});

function post(body: BodyInit | null, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
    // Required by Node's fetch implementation for stream bodies.
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
}

test("readJsonBody: parses small JSON, 413 over the cap (declared or not), 400 for garbage", async () => {
  assert.deepEqual(await readJsonBody(post(JSON.stringify({ email: "a@b.co" }))), { ok: true, body: { email: "a@b.co" } });

  // Declared too large → refused from the header alone.
  const declared = await readJsonBody(post("{}", { "content-length": String(AUTH_BODY_MAX_BYTES + 1) }));
  assert.deepEqual(declared, { ok: false, status: 413, error: "Request body is too large." });

  // No Content-Length (streamed / chunked) → counted while reading, abandoned once over.
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(4_000).fill(0x20));
      if (pulled > 1_000) controller.close();
    },
  });
  const streamed = await readJsonBody(post(stream));
  assert.equal(streamed.ok, false);
  assert.equal(streamed.ok === false && streamed.status, 413);
  assert.ok(pulled < 20, `stopped reading early (pulled ${pulled} chunks)`);

  // A body just over the cap with an honest length.
  const big = await readJsonBody(post(JSON.stringify({ pad: "x".repeat(AUTH_BODY_MAX_BYTES) })));
  assert.equal(big.ok === false && big.status, 413);
  // Exactly at the cap is fine.
  const pad = "x".repeat(AUTH_BODY_MAX_BYTES - JSON.stringify({ pad: "" }).length);
  assert.equal((await readJsonBody(post(JSON.stringify({ pad })))).ok, true);

  for (const garbage of ["", "{", "not json", "￾"]) {
    const r = await readJsonBody(post(garbage));
    assert.equal(r.ok === false && r.status, 400, JSON.stringify(garbage));
  }
  const invalidUtf8 = await readJsonBody(post(new Uint8Array([0x22, 0xff, 0xfe, 0x22])));
  assert.equal(invalidUtf8.ok === false && invalidUtf8.status, 400);
  const badLength = await readJsonBody(post("{}", { "content-length": "abc" }));
  assert.equal(badLength.ok === false && badLength.status, 400);
});

// --- proxy path rules ----------------------------------------------------------------------------

test("isTraversalPath: `..` segments, backslashes and encoded slash/backslash/dot/percent, any case", () => {
  for (const bad of [
    "/_next/..%2fday-trade-desk.html",
    "/_next/..%2Fday-trade-desk.html",
    "/_next/static/..%2f..%2fday-trade-desk.html",
    "/_next/static/../../day-trade-desk.html",
    "/_next/..",
    "/..",
    "/_next/..%5cday-trade-desk.html",
    "/_next/..%5Cday-trade-desk.html",
    "/_next/..\\day-trade-desk.html",
    "/_next/%2e%2e/day-trade-desk.html",
    "/_next/%2E%2E%2Fday-trade-desk.html",
    "/_next/%252e%252e%252fday-trade-desk.html",
    "/favicon.ico%2f..%2fday-trade-desk.html",
    "/x/..%2fday-trade-desk.html",
    "/day-trade-desk%2ehtml",
  ]) {
    assert.equal(isTraversalPath(bad), true, bad);
  }
  for (const ok of [
    "/",
    "/login",
    "/api/admin/users/u_0123456789abcdef01234567",
    "/_next/static/chunks/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_1di75ot._.js",
    "/_next/static/chunks/node_modules_%40swc_helpers_cjs_1r9vbqw._.js",
    "/_next/static/chunks/abc.._.js", // two dots inside a file name are not a traversal
    "/_next/static/media/font.p.woff2",
    "/day-trade-desk.html",
  ]) {
    assert.equal(isTraversalPath(ok), false, ok);
  }
});

test("admin-only paths: matched after decoding, case-folding and slash cleanup", () => {
  for (const p of ["/day-trade-desk.html", "/Day-Trade-Desk.HTML", "/day-trade-desk.html/", "//day-trade-desk.html", "/day%2Dtrade-desk.html", "/%zz"]) {
    assert.equal(isAdminOnlyPath(p), true, p);
  }
  for (const p of ["/", "/login", "/admin", "/day-trade-desk.htm", "/x/day-trade-desk.html", "/api/desk"]) {
    assert.equal(isAdminOnlyPath(p), false, p);
  }
  assert.equal(canonicalPath("/A//B/"), "/a/b");
  assert.equal(canonicalPath("/%E0%A4%A"), null);
});

test("isPublicNextAsset: only static assets, the image optimizer and the HMR endpoint", () => {
  for (const p of ["/_next/static/chunks/a.js", "/_next/static/media/x.woff2", "/_next/image", "/_next/image/x", "/_next/webpack-hmr"]) {
    assert.equal(isPublicNextAsset(p), true, p);
  }
  for (const p of ["/_next", "/_next/", "/_next/foo", "/_next/data/x.json", "/_next/staticx/a.js", "/_next/imagex", "/_next/..%2fx", "/day-trade-desk.html"]) {
    assert.equal(isPublicNextAsset(p), false, p);
  }
});
