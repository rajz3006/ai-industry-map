import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  ConfigValidationError,
  getConfig,
  invalidateConfigCache,
  normalizeConfig,
  updateConfig,
} from "../src/lib/auth/config.ts";
import {
  DEFAULT_CONFIG,
  FAIL_CLOSED_CONFIG,
  GRANTABLE_TAB_KEYS,
  REFRESH_OPTIONS,
  REFRESH_OPTIONS_MS,
  sanitizeNextPath,
  TAB_DEFS,
  TAB_KEYS,
  tabsForRole,
} from "../src/lib/auth/tabs.ts";
import type { AppConfig } from "../src/lib/auth/types.ts";
import type { Kv } from "../src/lib/store/kv.ts";
import { setKvForTests } from "../src/lib/store/kv.ts";
import { MemoryKv } from "../src/lib/store/memoryKv.ts";

let kv: MemoryKv;
beforeEach(() => {
  kv = new MemoryKv();
  setKvForTests(kv);
  invalidateConfigCache();
});
afterEach(() => {
  setKvForTests(null);
  invalidateConfigCache();
});

const invalid = (pattern: RegExp) => (err: unknown) => {
  assert.ok(err instanceof ConfigValidationError, `expected ConfigValidationError, got ${String(err)}`);
  assert.match(err.message, pattern);
  return true;
};

// --- tabs.ts -------------------------------------------------------------------------------------

test("tabs: definitions match the contract table", () => {
  assert.deepEqual(TAB_KEYS, [
    "network", "overview", "markets", "movers", "calendar",
    "opportunities", "catalyst", "sweep", "closing", "evaluator", "backtest", "trading",
  ]);
  assert.deepEqual(GRANTABLE_TAB_KEYS, TAB_KEYS.filter((k) => k !== "trading"));
  assert.ok(TAB_DEFS.every((t) => t.label && t.description));
  assert.deepEqual(DEFAULT_CONFIG.tabMatrix.user, ["network", "overview", "markets", "movers", "calendar"]);
  assert.deepEqual(DEFAULT_CONFIG.tabMatrix.member, ["network", "overview", "markets", "movers", "calendar", "opportunities", "catalyst", "sweep"]);
  assert.equal(DEFAULT_CONFIG.signupMode, "open");
  assert.equal(DEFAULT_CONFIG.quoteRefreshMs, 300_000);
  assert.deepEqual(REFRESH_OPTIONS_MS, [60_000, 300_000, 900_000, 1_800_000, 3_600_000]);
  assert.deepEqual(REFRESH_OPTIONS.map((o) => o.label), ["1 min", "5 min", "15 min", "30 min", "60 min"]);
});

test("tabsForRole: admin gets everything; others get their row, never `trading`", () => {
  assert.deepEqual(tabsForRole("admin", DEFAULT_CONFIG), TAB_KEYS);
  assert.deepEqual(tabsForRole("admin", { tabMatrix: { member: [], user: [] } }), TAB_KEYS);
  assert.deepEqual(tabsForRole("user", DEFAULT_CONFIG), DEFAULT_CONFIG.tabMatrix.user);
  assert.deepEqual(tabsForRole("member", DEFAULT_CONFIG), DEFAULT_CONFIG.tabMatrix.member);
  assert.deepEqual(tabsForRole("user", { tabMatrix: { member: ["closing"], user: [] } }), []);
  // Even a hand-corrupted matrix cannot grant the Trade Desk or invent tabs; order is canonical.
  const rogue = { tabMatrix: { member: [], user: ["trading", "markets", "bogus", "network"] } } as unknown as AppConfig;
  assert.deepEqual(tabsForRole("user", rogue), ["network", "markets"]);
});

test("sanitizeNextPath: only same-site absolute paths survive", () => {
  for (const ok of ["/", "/admin", "/a/b?x=1&y=2#frag", "/login?next=/admin"]) {
    assert.equal(sanitizeNextPath(ok), ok);
  }
  for (const bad of [
    undefined, null, "", "admin", "https://evil.example", "//evil.example", "/\\evil.example", "\\/evil.example",
    "/ok\\path", "javascript:alert(1)", "/a\nb", "/a\tb", " /admin", `/${"x".repeat(3000)}`,
  ]) {
    assert.equal(sanitizeNextPath(bad), "/", String(bad).slice(0, 30));
  }
});

// --- getConfig -----------------------------------------------------------------------------------

test("getConfig: defaults when nothing is stored, and callers get private copies", async () => {
  const config = await getConfig();
  assert.deepEqual(config, DEFAULT_CONFIG);
  config.tabMatrix.user.push("trading");
  config.signupMode = "closed";
  assert.deepEqual(await getConfig(), DEFAULT_CONFIG);
  assert.equal(DEFAULT_CONFIG.tabMatrix.user.includes("trading"), false);
});

test("normalizeConfig: bad stored data can never brick the app or grant `trading`", () => {
  assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig("garbage"), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig([]), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig({}), DEFAULT_CONFIG);

  const fixed = normalizeConfig({
    tabMatrix: { user: ["trading", "evaluator", "nope", "network", "network", 7], member: "all", admin: ["network"] },
    quoteRefreshMs: 1234,
    signupMode: "whenever",
    maxSignupsPerDay: 12.5,
    updatedAt: "yesterday",
    updatedBy: 99,
    extra: true,
  });
  assert.deepEqual(fixed, {
    tabMatrix: { user: ["network", "evaluator"], member: DEFAULT_CONFIG.tabMatrix.member },
    quoteRefreshMs: 300_000,
    signupMode: "open",
    maxSignupsPerDay: 50,
    updatedAt: 0,
    updatedBy: "default",
  });
  for (const bad of [-1, 10_001, "50", null, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
    assert.equal(normalizeConfig({ maxSignupsPerDay: bad }).maxSignupsPerDay, 50, String(bad));
  }

  // Valid values pass through; an explicitly empty row stays empty (admin revoked everything).
  const kept = normalizeConfig({
    tabMatrix: { user: [], member: ["backtest"] },
    quoteRefreshMs: 900_000,
    signupMode: "approval",
    maxSignupsPerDay: 0,
    updatedAt: 5,
    updatedBy: "owner@example.com",
  });
  assert.deepEqual(kept, {
    tabMatrix: { user: [], member: ["backtest"] },
    quoteRefreshMs: 900_000,
    signupMode: "approval",
    maxSignupsPerDay: 0,
    updatedAt: 5,
    updatedBy: "owner@example.com",
  });
});

test("getConfig: normalizes whatever is in the store", async () => {
  await kv.set("config:app", { tabMatrix: { user: ["trading", "closing"] }, quoteRefreshMs: 5, signupMode: "closed" });
  const config = await getConfig();
  assert.deepEqual(config.tabMatrix.user, ["closing"]);
  assert.deepEqual(config.tabMatrix.member, DEFAULT_CONFIG.tabMatrix.member);
  assert.equal(config.quoteRefreshMs, 300_000);
  assert.equal(config.signupMode, "closed");
});

test("getConfig: cached briefly; updateConfig and invalidateConfigCache refresh it", async () => {
  assert.equal((await getConfig()).signupMode, "open");
  // A write that bypasses updateConfig (e.g. another server instance) is not seen until the cache expires…
  await kv.set("config:app", { ...DEFAULT_CONFIG, signupMode: "closed" });
  assert.equal((await getConfig()).signupMode, "open");
  // …or is invalidated.
  invalidateConfigCache();
  assert.equal((await getConfig()).signupMode, "closed");
  // updateConfig invalidates on its own.
  await updateConfig({ signupMode: "approval" }, "owner@example.com");
  assert.equal((await getConfig()).signupMode, "approval");
});

test("getConfig: datastore down → last known config, else FAIL-CLOSED (never throws)", async () => {
  const originalError = console.error;
  console.error = () => undefined;
  const down = { get: async () => { throw new Error("kv down"); } } as unknown as Kv;
  try {
    setKvForTests(down);
    // Nothing loaded yet and the store cannot be read: no tabs for member/user, sign-ups closed.
    const closed = await getConfig();
    assert.deepEqual(closed, FAIL_CLOSED_CONFIG);
    assert.deepEqual(tabsForRole("user", closed), []);
    assert.deepEqual(tabsForRole("member", closed), []);
    assert.deepEqual(tabsForRole("admin", closed), [...TAB_KEYS]);
    assert.equal(closed.signupMode, "closed");
    assert.equal(closed.maxSignupsPerDay, 0);
    // A private copy: mutating it must not poison the shared constant.
    closed.tabMatrix.user.push("network");
    assert.deepEqual(FAIL_CLOSED_CONFIG.tabMatrix.user, []);

    // "Reachable but nothing stored" is a different case and still yields the open defaults.
    setKvForTests(kv);
    invalidateConfigCache();
    assert.deepEqual(await getConfig(), DEFAULT_CONFIG);

    setKvForTests(kv);
    await updateConfig({ tabMatrix: { user: ["network"] } }, "owner@example.com");
    assert.deepEqual((await getConfig()).tabMatrix.user, ["network"]);

    // Simulate the cache having expired while the store is down: the stale copy is still used
    // rather than quietly widening access back to the defaults.
    const g = globalThis as unknown as { __aimapConfigCache: { at: number } };
    g.__aimapConfigCache.at = 0;
    setKvForTests(down);
    assert.deepEqual((await getConfig()).tabMatrix.user, ["network"]);
  } finally {
    console.error = originalError;
  }
});

// --- updateConfig --------------------------------------------------------------------------------

test("updateConfig: applies a partial update and stamps updatedAt / updatedBy", async () => {
  const before = Date.now();
  const updated = await updateConfig({ quoteRefreshMs: 60_000 }, "owner@example.com");
  assert.equal(updated.quoteRefreshMs, 60_000);
  assert.deepEqual(updated.tabMatrix, DEFAULT_CONFIG.tabMatrix);
  assert.equal(updated.signupMode, "open");
  assert.equal(updated.updatedBy, "owner@example.com");
  assert.ok(updated.updatedAt >= before);
  assert.deepEqual(await kv.get("config:app"), updated);

  // One role's row can change without touching the other.
  const next = await updateConfig({ tabMatrix: { user: ["markets", "network", "markets"] } }, "owner@example.com");
  assert.deepEqual(next.tabMatrix.user, ["network", "markets"]);
  assert.deepEqual(next.tabMatrix.member, DEFAULT_CONFIG.tabMatrix.member);
  assert.equal(next.quoteRefreshMs, 60_000);

  const all = await updateConfig({ tabMatrix: { member: [...GRANTABLE_TAB_KEYS], user: [] }, signupMode: "approval" }, "owner@example.com");
  assert.deepEqual(all.tabMatrix, { member: [...GRANTABLE_TAB_KEYS], user: [] });
  assert.equal(all.signupMode, "approval");
});

test("updateConfig: `trading` is stripped, never stored", async () => {
  const updated = await updateConfig({ tabMatrix: { member: ["trading", "closing"], user: ["trading"] } }, "owner@example.com");
  assert.deepEqual(updated.tabMatrix, { member: ["closing"], user: [] });
  const stored = await kv.get<AppConfig>("config:app");
  assert.equal(JSON.stringify(stored).includes("trading"), false);
});

test("updateConfig: the client can PUT back the whole config it fetched", async () => {
  const fetched = await getConfig();
  const saved = await updateConfig({ ...fetched, signupMode: "closed", updatedBy: "spoofed" }, "owner@example.com");
  assert.equal(saved.signupMode, "closed");
  assert.equal(saved.updatedBy, "owner@example.com");
});

test("updateConfig: rejects bad input with a descriptive error and stores nothing", async () => {
  const by = "owner@example.com";
  await assert.rejects(updateConfig(null, by), invalid(/JSON object/));
  await assert.rejects(updateConfig([], by), invalid(/JSON object/));
  await assert.rejects(updateConfig("closed", by), invalid(/JSON object/));
  await assert.rejects(updateConfig({ signupMode: "sometimes" }, by), invalid(/signupMode.*open, approval, closed/));
  await assert.rejects(updateConfig({ signupMode: 1 }, by), invalid(/signupMode/));
  await assert.rejects(updateConfig({ quoteRefreshMs: 1000 }, by), invalid(/quoteRefreshMs.*60000/));
  await assert.rejects(updateConfig({ quoteRefreshMs: "300000" }, by), invalid(/quoteRefreshMs/));
  await assert.rejects(updateConfig({ quoteRefreshMs: 0 }, by), invalid(/quoteRefreshMs/));
  await assert.rejects(updateConfig({ tabMatrix: [] }, by), invalid(/tabMatrix/));
  await assert.rejects(updateConfig({ tabMatrix: { user: "network" } }, by), invalid(/tabMatrix\.user.*array/));
  await assert.rejects(updateConfig({ tabMatrix: { user: ["network", "secret-tab"] } }, by), invalid(/Unknown tab key.*secret-tab/));
  await assert.rejects(updateConfig({ tabMatrix: { member: [42] } }, by), invalid(/Unknown tab key/));
  await assert.rejects(updateConfig({ tabMatrix: { admin: ["network"] } }, by), invalid(/roles.*admin/));
  await assert.rejects(updateConfig({ theme: "dark" }, by), invalid(/Unknown setting.*theme/));
  // A request that is partly valid is rejected as a whole.
  await assert.rejects(updateConfig({ signupMode: "closed", quoteRefreshMs: 7 }, by), invalid(/quoteRefreshMs/));

  assert.equal(await kv.get("config:app"), null);
  assert.deepEqual(await getConfig(), DEFAULT_CONFIG);
});

test("maxSignupsPerDay: default 50, validated integer 0–10000, 0 allowed", async () => {
  assert.equal(DEFAULT_CONFIG.maxSignupsPerDay, 50);
  assert.equal((await getConfig()).maxSignupsPerDay, 50);

  assert.equal((await updateConfig({ maxSignupsPerDay: 0 }, "owner@example.com")).maxSignupsPerDay, 0);
  assert.equal((await getConfig()).maxSignupsPerDay, 0);
  assert.equal((await updateConfig({ maxSignupsPerDay: 10_000 }, "owner@example.com")).maxSignupsPerDay, 10_000);
  // Other fields are untouched by a cap-only update, and vice versa.
  assert.equal((await updateConfig({ signupMode: "approval" }, "owner@example.com")).maxSignupsPerDay, 10_000);

  for (const bad of [-1, 10_001, 2.5, "20", null, Number.NaN, true, []]) {
    await assert.rejects(updateConfig({ maxSignupsPerDay: bad }, "owner@example.com"), ConfigValidationError, String(bad));
  }
  assert.equal((await getConfig()).maxSignupsPerDay, 10_000);
});
