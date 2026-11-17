import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { clientAddress, normalizeAddress } from "../src/lib/auth/clientAddress.ts";
import {
  isLoginBlocked,
  LOGIN_ACCOUNT_FAILURE_LIMIT,
  LOGIN_PAIR_FAILURE_LIMIT,
  recordLoginFailure,
} from "../src/lib/auth/loginThrottle.ts";
import {
  localRateLimit,
  localRateLimitPeek,
  rateKeyFor,
  rateLimit,
  rateLimitPeek,
} from "../src/lib/auth/rateLimit.ts";
import type { Kv } from "../src/lib/store/kv.ts";
import { setKvForTests } from "../src/lib/store/kv.ts";
import { MemoryKv } from "../src/lib/store/memoryKv.ts";
import { fakeClock } from "./helpers.ts";

// Aligned to a 600 s window boundary so "N seconds into the window" is exact.
const T0 = 1_800_000_000_000 - (1_800_000_000_000 % 600_000);
let clock: ReturnType<typeof fakeClock>;
let kv: MemoryKv;

beforeEach(() => {
  clock = fakeClock(T0);
  kv = new MemoryKv({ now: clock.now });
  setKvForTests(kv);
  delete (globalThis as unknown as Record<string, unknown>).__aimapLocalRateLimit;
});
afterEach(() => setKvForTests(null));

test("rateLimit: allows `limit` requests per window, then blocks with a retry hint", async () => {
  for (let i = 1; i <= 3; i++) {
    const r = await rateLimit("login-ip", "1.2.3.4", 3, 600, clock.now());
    assert.deepEqual(r, { ok: true, count: i, limit: 3, retryAfterSec: 600 });
  }
  clock.advance(100_000);
  const blocked = await rateLimit("login-ip", "1.2.3.4", 3, 600, clock.now());
  assert.deepEqual(blocked, { ok: false, count: 4, limit: 3, retryAfterSec: 500 });
});

test("rateLimit: a new window starts a fresh count and the old key expires", async () => {
  for (let i = 0; i < 5; i++) await rateLimit("b", "id", 3, 600, clock.now());
  assert.equal((await rateLimit("b", "id", 3, 600, clock.now())).ok, false);

  clock.advance(599_000);
  assert.equal((await rateLimit("b", "id", 3, 600, clock.now())).ok, false, "still the same window");
  clock.advance(1_000);
  const fresh = await rateLimit("b", "id", 3, 600, clock.now());
  assert.deepEqual(fresh, { ok: true, count: 1, limit: 3, retryAfterSec: 600 });

  // The first window's counter carried a TTL of one window length, so it is gone by now.
  const firstWindowKey = `rl:b:id:${Math.floor(T0 / 600_000)}`;
  assert.equal(await kv.get(firstWindowKey), null);
  assert.equal(await kv.get(`rl:b:id:${Math.floor(T0 / 600_000) + 1}`), 1);
});

test("rateLimit: buckets and ids are independent", async () => {
  for (let i = 0; i < 2; i++) await rateLimit("login-ip", "1.1.1.1", 2, 600, clock.now());
  assert.equal((await rateLimit("login-ip", "1.1.1.1", 2, 600, clock.now())).ok, false);
  assert.equal((await rateLimit("login-ip", "2.2.2.2", 2, 600, clock.now())).ok, true);
  assert.equal((await rateLimit("signup-ip", "1.1.1.1", 2, 600, clock.now())).ok, true);
});

test("rateLimit: concurrent requests are counted exactly", async () => {
  const results = await Promise.all(Array.from({ length: 10 }, () => rateLimit("b", "burst", 4, 60, clock.now())));
  assert.equal(results.filter((r) => r.ok).length, 4);
  assert.equal(results.filter((r) => !r.ok).length, 6);
});

test("rateLimit: awkward ids are hashed into a safe, stable key", async () => {
  const weird = "someone+tag@example.com with spaces / and: colons " + "x".repeat(200);
  assert.equal((await rateLimit("b", weird, 1, 60, clock.now())).ok, true);
  assert.equal((await rateLimit("b", weird, 1, 60, clock.now())).ok, false);
  assert.equal(await kv.get(`rl:b:${rateKeyFor(weird)}:${Math.floor(clock.now() / 60_000)}`), 2);
  assert.match(rateKeyFor(weird), /^[0-9a-f]{32}$/);
  assert.equal(rateKeyFor("a@b.co"), rateKeyFor("a@b.co"));
  assert.notEqual(rateKeyFor("a@b.co"), rateKeyFor("a@b.com"));
  // IPv6 addresses are used as-is.
  await rateLimit("b", "2001:db8::1", 5, 60, clock.now());
  assert.equal(await kv.get(`rl:b:2001:db8::1:${Math.floor(clock.now() / 60_000)}`), 1);
});

test("rateLimit: propagates a datastore failure (the caller decides open vs closed)", async () => {
  setKvForTests({ incr: async () => { throw new Error("kv down"); } } as unknown as Kv);
  await assert.rejects(rateLimit("b", "id", 3, 60), /kv down/);
});

test("localRateLimit: same windows, counted in-process", () => {
  for (let i = 1; i <= 2; i++) {
    assert.deepEqual(localRateLimit("login-ip", "9.9.9.9", 2, 600, clock.now()), { ok: true, count: i, limit: 2, retryAfterSec: 600 });
  }
  clock.advance(30_000);
  assert.deepEqual(localRateLimit("login-ip", "9.9.9.9", 2, 600, clock.now()), { ok: false, count: 3, limit: 2, retryAfterSec: 570 });
  assert.equal(localRateLimit("login-ip", "8.8.8.8", 2, 600, clock.now()).ok, true);
  clock.advance(570_000);
  assert.equal(localRateLimit("login-ip", "9.9.9.9", 2, 600, clock.now()).count, 1);
});

test("rateLimitPeek: reads counters without counting; missing = 0", async () => {
  const checks = [
    { bucket: "a", id: "one", windowSec: 600 },
    { bucket: "b", id: "two", windowSec: 3600 },
  ];
  assert.deepEqual(await rateLimitPeek(checks, clock.now()), [0, 0]);
  await rateLimit("a", "one", 5, 600, clock.now());
  await rateLimit("a", "one", 5, 600, clock.now());
  assert.deepEqual(await rateLimitPeek(checks, clock.now()), [2, 0]);
  assert.deepEqual(await rateLimitPeek(checks, clock.now()), [2, 0], "peeking does not count");
  clock.advance(600_000);
  assert.deepEqual(await rateLimitPeek(checks, clock.now()), [0, 0], "new window");
  assert.deepEqual(await rateLimitPeek([], clock.now()), []);

  assert.equal(localRateLimitPeek("p", "x", 600, clock.now()), 0);
  localRateLimit("p", "x", 5, 600, clock.now());
  assert.equal(localRateLimitPeek("p", "x", 600, clock.now()), 1);
});

// --- client address ------------------------------------------------------------------------------

const xff = (value?: string, realIp?: string) =>
  new Headers({ ...(value === undefined ? {} : { "x-forwarded-for": value }), ...(realIp ? { "x-real-ip": realIp } : {}) });

test("clientAddress off Vercel: LAST x-forwarded-for entry (a client-supplied first hop is ignored)", () => {
  assert.equal(clientAddress(xff("203.0.113.7"), false), "203.0.113.7");
  // The client wrote "1.2.3.4"; the proxy in front of the app appended the real peer.
  assert.equal(clientAddress(xff("1.2.3.4, 203.0.113.7"), false), "203.0.113.7");
  assert.equal(clientAddress(xff(" 9.9.9.9 , 8.8.8.8,  203.0.113.7 "), false), "203.0.113.7");
  // Rotating the spoofed first hop does not change the key.
  const keys = new Set(["1.1.1.1", "2.2.2.2", "3.3.3.3"].map((fake) => clientAddress(xff(`${fake}, 203.0.113.7`), false)));
  assert.equal(keys.size, 1);
  // x-real-ip is client-controlled off Vercel and is not consulted.
  assert.equal(clientAddress(xff("203.0.113.7", "6.6.6.6"), false), "203.0.113.7");
  // No header → one shared bucket, never "no limit".
  assert.equal(clientAddress(xff(), false), "unknown");
  assert.equal(clientAddress(xff(""), false), "unknown");
  assert.equal(clientAddress(xff("10.0.0.1, "), false), "10.0.0.1");
});

test("clientAddress on Vercel: x-real-ip, else the first x-forwarded-for entry", () => {
  assert.equal(clientAddress(xff("203.0.113.7, 10.0.0.1", "198.51.100.4"), true), "198.51.100.4");
  assert.equal(clientAddress(xff("203.0.113.7, 10.0.0.1"), true), "203.0.113.7");
  assert.equal(clientAddress(xff(), true), "unknown");
});

test("normalizeAddress: IPv6 collapses to its /64; junk never mints a new bucket", () => {
  assert.equal(normalizeAddress("203.0.113.7"), "203.0.113.7");
  assert.equal(normalizeAddress("203.0.113.7:51234"), "203.0.113.7");
  // Same /64, different interface ids → one key.
  const a = normalizeAddress("2001:db8:abcd:12:1111:2222:3333:4444");
  const b = normalizeAddress("2001:0DB8:ABCD:0012::1");
  const c = normalizeAddress("[2001:db8:abcd:12:ffff:ffff:ffff:ffff]:443");
  assert.equal(a, "2001:db8:abcd:12::/64");
  assert.equal(b, a);
  assert.equal(c, a);
  // A different /64 is a different key.
  assert.equal(normalizeAddress("2001:db8:abcd:13::1"), "2001:db8:abcd:13::/64");
  assert.equal(normalizeAddress("::1"), "0:0:0:0::/64");
  assert.equal(normalizeAddress("fe80::1%eth0"), "fe80:0:0:0::/64");
  // IPv4-mapped IPv6 is the IPv4 address.
  assert.equal(normalizeAddress("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(normalizeAddress("::ffff:cb00:7107"), "203.0.113.7");
  for (const junk of ["", "  ", "not-an-ip", "999.1.1.1", "1.2.3", "2001:db8:::1", "a".repeat(500), null, undefined]) {
    assert.equal(normalizeAddress(junk), "unknown", String(junk).slice(0, 20));
  }
  assert.equal(clientAddress(xff("2001:db8:abcd:12:1:2:3:4"), false), "2001:db8:abcd:12::/64");
});

// --- login failure throttle ----------------------------------------------------------------------

const VICTIM = "victim@example.com";
const stored = (nowMs: number) => ({ accountBackstop: true, nowMs });

test("login throttle: only failures count, and the lock is per account + address", async () => {
  // Nothing recorded: a correct login is never blocked and never counted (the route only calls
  // recordLoginFailure after a failed verification).
  for (let i = 0; i < 50; i++) {
    assert.equal((await isLoginBlocked(VICTIM, "198.51.100.1", stored(clock.now()))).blocked, false);
  }
  assert.deepEqual(
    await rateLimitPeek([{ bucket: "login-fail", id: rateKeyFor(`${VICTIM}|198.51.100.1`), windowSec: 600 }], clock.now()),
    [0],
    "looking counts nothing"
  );

  // An attacker at address A fails 8 times.
  for (let i = 0; i < LOGIN_PAIR_FAILURE_LIMIT; i++) {
    assert.equal((await isLoginBlocked(VICTIM, "203.0.113.66", stored(clock.now()))).blocked, false, `attempt ${i + 1}`);
    await recordLoginFailure(VICTIM, "203.0.113.66", stored(clock.now()));
  }
  // A is now locked out of that account…
  const locked = await isLoginBlocked(VICTIM, "203.0.113.66", stored(clock.now()));
  assert.equal(locked.blocked, true);
  assert.ok(locked.retryAfterSec > 0 && locked.retryAfterSec <= 600);
  // …but the victim, at their own address, is not,
  assert.equal((await isLoginBlocked(VICTIM, "198.51.100.1", stored(clock.now()))).blocked, false);
  // and A is not locked out of OTHER accounts by this.
  assert.equal((await isLoginBlocked("someone-else@example.com", "203.0.113.66", stored(clock.now()))).blocked, false);

  // The pair lock ends with its 10-minute window.
  clock.advance(600_000);
  assert.equal((await isLoginBlocked(VICTIM, "203.0.113.66", stored(clock.now()))).blocked, false);
});

test("login throttle: 100 failures/hour on one account from many addresses blocks everyone (backstop)", async () => {
  for (let i = 0; i < LOGIN_ACCOUNT_FAILURE_LIMIT - 1; i++) {
    await recordLoginFailure(VICTIM, `203.0.113.${i % 250}`, stored(clock.now()));
  }
  assert.equal((await isLoginBlocked(VICTIM, "198.51.100.1", stored(clock.now()))).blocked, false, "99 failures: still open");
  await recordLoginFailure(VICTIM, "192.0.2.200", stored(clock.now()));
  const blocked = await isLoginBlocked(VICTIM, "198.51.100.1", stored(clock.now()));
  assert.equal(blocked.blocked, true);
  assert.ok(blocked.retryAfterSec > 0 && blocked.retryAfterSec <= 3600);
  clock.advance(3_600_000);
  assert.equal((await isLoginBlocked(VICTIM, "198.51.100.1", stored(clock.now()))).blocked, false);
});

test("login throttle: the admin has no account-wide backstop — other addresses can never lock the owner out", async () => {
  const admin = (nowMs: number) => ({ accountBackstop: false, nowMs });
  for (let i = 0; i < 500; i++) {
    await recordLoginFailure("owner@example.com", `203.0.${Math.floor(i / 250)}.${i % 250}`, admin(clock.now()));
  }
  assert.equal((await isLoginBlocked("owner@example.com", "198.51.100.1", admin(clock.now()))).blocked, false);
  // The attacker's own address is still locked after its 8 failures.
  for (let i = 0; i < LOGIN_PAIR_FAILURE_LIMIT; i++) await recordLoginFailure("owner@example.com", "192.0.2.9", admin(clock.now()));
  assert.equal((await isLoginBlocked("owner@example.com", "192.0.2.9", admin(clock.now()))).blocked, true);
});

test("login throttle: `local` mode keeps the same rule in process memory when the KV is down", async () => {
  setKvForTests({
    incr: async () => { throw new Error("kv down"); },
    mget: async () => { throw new Error("kv down"); },
  } as unknown as Kv);
  const opts = (nowMs: number) => ({ accountBackstop: false, local: true, nowMs });
  await assert.rejects(isLoginBlocked("owner@example.com", "192.0.2.77", { accountBackstop: false, nowMs: clock.now() }));
  for (let i = 0; i < LOGIN_PAIR_FAILURE_LIMIT; i++) {
    assert.equal((await isLoginBlocked("owner@example.com", "192.0.2.77", opts(clock.now()))).blocked, false);
    await recordLoginFailure("owner@example.com", "192.0.2.77", opts(clock.now()));
  }
  assert.equal((await isLoginBlocked("owner@example.com", "192.0.2.77", opts(clock.now()))).blocked, true);
  assert.equal((await isLoginBlocked("owner@example.com", "192.0.2.78", opts(clock.now()))).blocked, false);
});
