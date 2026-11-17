import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { verifyPassword } from "../src/lib/auth/password.ts";
import type { UserRecord } from "../src/lib/auth/types.ts";
import {
  adminLoginId,
  adminSessionUser,
  adminSessionVersion,
  bumpAdminSessionEpoch,
  bumpSessionVersion,
  cleanName,
  createUser,
  deleteUser,
  getAdminAccount,
  getAdminSessionEpoch,
  invalidateAdminEpochCache,
  getUserByEmail,
  getUserById,
  isAdminLoginId,
  isValidEmail,
  listUsers,
  normalizeEmail,
  recordLogin,
  toPublicUser,
  toSessionUser,
  touchLastSeen,
  updateUser,
  UserError,
  userStats,
  verifyAdminLogin,
} from "../src/lib/auth/users.ts";
import type { Kv } from "../src/lib/store/kv.ts";
import { setKvForTests } from "../src/lib/store/kv.ts";
import { MemoryKv } from "../src/lib/store/memoryKv.ts";
import { setEnv } from "./helpers.ts";

let kv: MemoryKv;
let restore: () => void = () => undefined;
const originalWarn = console.warn;

beforeEach(() => {
  kv = new MemoryKv();
  setKvForTests(kv);
  restore = setEnv({
    ADMIN_EMAIL: "owner@example.com",
    ADMIN_USERNAME: undefined,
    ADMIN_PASSWORD: "owner-password-123",
    SESSION_SECRET: "unit-test-secret-0123456789abcdef",
    NODE_ENV: "test",
  });
  console.warn = () => undefined;
});
afterEach(() => {
  setKvForTests(null);
  restore();
  console.warn = originalWarn;
});

const isExists = (err: unknown) => err instanceof UserError && err.code === "exists";
const isInvalid = (err: unknown) => err instanceof UserError && err.code === "invalid";

// --- validation ----------------------------------------------------------------------------------

test("email + name validation", () => {
  assert.equal(normalizeEmail("  Ada@Example.COM "), "ada@example.com");
  for (const ok of ["a@b.co", "first.last+tag@sub.example.org", "  Ada@Example.com  "]) {
    assert.equal(isValidEmail(ok), true, ok);
  }
  for (const bad of ["", "ada", "ada@", "@example.com", "ada@example", "a b@example.com", "a@b@c.com", `${"x".repeat(250)}@e.co`, 42, null, undefined]) {
    assert.equal(isValidEmail(bad), false, String(bad).slice(0, 30));
  }
  assert.equal(cleanName("  Ada Lovelace  "), "Ada Lovelace");
  assert.equal(cleanName("x".repeat(80)), "x".repeat(80));
  assert.equal(cleanName("x".repeat(81)), null);
  assert.equal(cleanName("   "), null);
  assert.equal(cleanName(""), null);
  assert.equal(cleanName(7), null);
});

test("email hygiene: printable ASCII only, at most 254 characters", () => {
  for (const bad of [
    "ad\u0430@example.com", // Cyrillic "а" look-alike
    "ada@ex\u00e4mple.com",
    "ada\u200b@example.com", // zero-width space
    "ada\u202e@example.com", // bidi override
    "ada\u0000@example.com",
    "ada\t@example.com",
    "ada@exam\u007fple.com",
    "ada\u00a0@example.com",
  ]) {
    assert.equal(isValidEmail(bad), false, JSON.stringify(bad));
  }
  const local = "x".repeat(254 - "@example.com".length);
  assert.equal(isValidEmail(`${local}@example.com`), true, "exactly 254");
  assert.equal(isValidEmail(`x${local}@example.com`), false, "255");
  assert.equal(isValidEmail(`${"x".repeat(5000)}@example.com`), false);
  assert.equal(isValidEmail("o'brien+tag_1@sub-domain.example.org"), true);
});

test("name hygiene: control / format characters stripped before the length check, NFC-normalised", () => {
  // Bidi override, zero-width space/joiner, BOM, soft hyphen and control characters disappear.
  assert.equal(cleanName("Ad\u202ea\u200b L\u200dove\ufefflace\u00ad\u0007\u0000"), "Ada Lovelace");
  assert.equal(cleanName("\u200b\u200b\u202e"), null, "only invisible characters → empty");
  assert.equal(cleanName("Tab\there"), "Tabhere");
  // NFC: "e" + combining acute becomes the single code point é.
  assert.equal(cleanName("Ren\u0065\u0301"), "Ren\u00e9");
  assert.equal(cleanName("Ren\u0065\u0301")?.length, 4);
  // Length is judged AFTER stripping: 80 visible characters padded with invisible ones still fit,
  assert.equal(cleanName(`\u200b${"x".repeat(80)}\u200b`), "x".repeat(80));
  // 81 visible ones do not, and a huge input is refused outright.
  assert.equal(cleanName(`${"x".repeat(81)}\u200b`), null);
  assert.equal(cleanName("x".repeat(100_000)), null);
  assert.equal(cleanName("Zoë Søren 李雷"), "Zoë Søren 李雷");
});

// --- create / lookup -----------------------------------------------------------------------------

test("createUser: stores a normalized record with defaults and a real password hash", async () => {
  const before = Date.now();
  const user = await createUser({ email: "  Ada@Example.com ", name: "  Ada  ", password: "analytical-engine" });
  assert.match(user.id, /^u_[0-9a-f]{24}$/);
  assert.equal(user.email, "ada@example.com");
  assert.equal(user.name, "Ada");
  assert.equal(user.role, "user");
  assert.equal(user.status, "active");
  assert.equal(user.loginCount, 0);
  assert.equal(user.lastLoginAt, null);
  assert.equal(user.lastSeenAt, null);
  assert.equal(user.sessionVersion, 1);
  assert.ok(user.createdAt >= before && user.createdAt <= Date.now());
  assert.notEqual(user.passwordHash, "analytical-engine");
  assert.equal(await verifyPassword("analytical-engine", user.passwordHash), true);

  assert.deepEqual(await getUserById(user.id), user);
  assert.deepEqual(await getUserByEmail("ADA@example.com"), user);
  assert.equal(await kv.get("user-email:ada@example.com"), user.id);
  assert.deepEqual(await kv.smembers("users"), [user.id]);
});

test("createUser: honours an explicit status/role (approval mode creates pending users)", async () => {
  const user = await createUser({ email: "p@example.com", name: "P", password: "password-1", status: "pending", role: "member" });
  assert.equal(user.status, "pending");
  assert.equal(user.role, "member");
});

test("createUser: a duplicate email is refused (case-insensitively) and leaves no debris", async () => {
  const first = await createUser({ email: "dup@example.com", name: "First", password: "password-1" });
  await assert.rejects(createUser({ email: "DUP@Example.com", name: "Second", password: "password-2" }), isExists);
  assert.deepEqual(await kv.smembers("users"), [first.id]);
  assert.equal((await getUserByEmail("dup@example.com"))?.name, "First");
});

test("createUser: two concurrent sign-ups for one email → exactly one succeeds", async () => {
  const attempts = await Promise.allSettled(
    Array.from({ length: 5 }, (_, i) => createUser({ email: "race@example.com", name: `Racer ${i}`, password: `password-${i}` }))
  );
  const won = attempts.filter((a): a is PromiseFulfilledResult<UserRecord> => a.status === "fulfilled");
  const lost = attempts.filter((a): a is PromiseRejectedResult => a.status === "rejected");
  assert.equal(won.length, 1);
  assert.equal(lost.length, 4);
  assert.ok(lost.every((l) => isExists(l.reason)));

  const winner = won[0].value;
  // The index, the set and the record all agree on the winner; the losers' records are gone.
  assert.equal(await kv.get("user-email:race@example.com"), winner.id);
  assert.deepEqual(await kv.smembers("users"), [winner.id]);
  assert.deepEqual(await getUserByEmail("race@example.com"), winner);
  assert.equal((await listUsers()).length, 1);
});

test("createUser: rejects bad input and the admin's login id", async () => {
  await assert.rejects(createUser({ email: "not-an-email", name: "X", password: "password-1" }), isInvalid);
  await assert.rejects(createUser({ email: "ok@example.com", name: "   ", password: "password-1" }), isInvalid);
  await assert.rejects(createUser({ email: "ok@example.com", name: "x".repeat(81), password: "password-1" }), isInvalid);
  await assert.rejects(createUser({ email: "Owner@Example.com", name: "Impostor", password: "password-1" }), isExists);
  assert.deepEqual(await listUsers(), []);
});

test("lookups: unknown ids/emails and the admin uid return null", async () => {
  assert.equal(await getUserById("u_missing"), null);
  assert.equal(await getUserById(""), null);
  assert.equal(await getUserById("admin"), null);
  assert.equal(await getUserByEmail("nobody@example.com"), null);
});

// --- list / public shape -------------------------------------------------------------------------

test("listUsers: newest first; toPublicUser never exposes passwordHash or sessionVersion", async () => {
  const a = await createUser({ email: "a@example.com", name: "A", password: "password-1" });
  const b = await createUser({ email: "b@example.com", name: "B", password: "password-1" });
  const c = await createUser({ email: "c@example.com", name: "C", password: "password-1" });
  // Force distinct, known creation times.
  await kv.set(`user:${a.id}`, { ...a, createdAt: 1000 });
  await kv.set(`user:${b.id}`, { ...b, createdAt: 3000 });
  await kv.set(`user:${c.id}`, { ...c, createdAt: 2000 });

  const users = await listUsers();
  assert.deepEqual(users.map((u) => u.email), ["b@example.com", "c@example.com", "a@example.com"]);

  const pub = toPublicUser(users[0]);
  assert.deepEqual(Object.keys(pub).sort(), ["createdAt", "email", "id", "lastLoginAt", "lastSeenAt", "loginCount", "name", "role", "status"]);
  assert.equal(JSON.stringify(users.map(toPublicUser)).includes("scrypt"), false);
  assert.deepEqual(toSessionUser(users[0]), { id: b.id, email: "b@example.com", name: "B", role: "user" });
});

test("listUsers: skips set members whose record is missing", async () => {
  const a = await createUser({ email: "a@example.com", name: "A", password: "password-1" });
  await kv.sadd("users", "u_ghost");
  assert.deepEqual((await listUsers()).map((u) => u.id), [a.id]);
});

// --- update / delete -----------------------------------------------------------------------------

test("updateUser: status/password bump sessionVersion; role and name do not", async () => {
  const user = await createUser({ email: "u@example.com", name: "U", password: "password-1" });

  const renamed = await updateUser(user.id, { name: "Renamed" });
  assert.equal(renamed?.name, "Renamed");
  assert.equal(renamed?.sessionVersion, 1);

  // A role change applies live through the guard, so existing sessions stay valid.
  const promoted = await updateUser(user.id, { role: "member" });
  assert.equal(promoted?.role, "member");
  assert.equal(promoted?.sessionVersion, 1);

  // Setting the same value again is not a change → sessions stay valid.
  assert.equal((await updateUser(user.id, { role: "member", status: "active" }))?.sessionVersion, 1);

  const disabled = await updateUser(user.id, { status: "disabled" });
  assert.equal(disabled?.status, "disabled");
  assert.equal(disabled?.sessionVersion, 2);

  const reset = await updateUser(user.id, { password: "brand-new-password" });
  assert.equal(reset?.sessionVersion, 3);
  assert.equal(await verifyPassword("brand-new-password", reset!.passwordHash), true);
  assert.equal(await verifyPassword("password-1", reset!.passwordHash), false);

  // Several changes in one patch bump once.
  assert.equal((await updateUser(user.id, { role: "user", status: "active" }))?.sessionVersion, 4);

  assert.deepEqual(await getUserById(user.id), await getUserByEmail("u@example.com"));
  assert.equal((await getUserById(user.id))?.name, "Renamed");
  assert.equal(await updateUser("u_missing", { name: "X" }), null);
  assert.equal(await updateUser("admin", { status: "disabled" }), null);
});

test("deleteUser: removes record, email index and set membership; email becomes free again", async () => {
  const keep = await createUser({ email: "keep@example.com", name: "Keep", password: "password-1" });
  const gone = await createUser({ email: "gone@example.com", name: "Gone", password: "password-1" });

  assert.equal(await deleteUser(gone.id), true);
  assert.equal(await getUserById(gone.id), null);
  assert.equal(await getUserByEmail("gone@example.com"), null);
  assert.equal(await kv.get("user-email:gone@example.com"), null);
  assert.deepEqual(await kv.smembers("users"), [keep.id]);
  assert.equal(await deleteUser(gone.id), false);
  assert.equal(await deleteUser("admin"), false);

  const again = await createUser({ email: "gone@example.com", name: "Back", password: "password-2" });
  assert.notEqual(again.id, gone.id);
});

// --- login bookkeeping ---------------------------------------------------------------------------

test("recordLogin / touchLastSeen update the bookkeeping fields only", async () => {
  const user = await createUser({ email: "l@example.com", name: "L", password: "password-1" });
  const first = await recordLogin(user.id, 5_000);
  assert.equal(first?.loginCount, 1);
  assert.equal(first?.lastLoginAt, 5_000);
  assert.equal(first?.lastSeenAt, 5_000);
  const second = await recordLogin(user.id, 9_000);
  assert.equal(second?.loginCount, 2);
  assert.equal(second?.lastLoginAt, 9_000);

  const seen = await touchLastSeen(user.id, 12_000);
  assert.equal(seen?.lastSeenAt, 12_000);
  assert.equal(seen?.lastLoginAt, 9_000);
  assert.equal(seen?.loginCount, 2);
  assert.equal(seen?.sessionVersion, 1);
  assert.equal(seen?.passwordHash, user.passwordHash);
  assert.deepEqual(await getUserById(user.id), seen);

  assert.equal(await recordLogin("u_missing"), null);
  assert.equal(await touchLastSeen("u_missing"), null);
});

// --- stats ---------------------------------------------------------------------------------------

test("userStats: counts by status, 7-day actives and 7-day sign-ups", () => {
  const DAY = 86_400_000;
  const now = 100 * DAY;
  const u = (status: UserRecord["status"], createdDaysAgo: number, seenDaysAgo: number | null) => ({
    status,
    createdAt: now - createdDaysAgo * DAY,
    lastSeenAt: seenDaysAgo === null ? null : now - seenDaysAgo * DAY,
  });
  const stats = userStats(
    [
      u("active", 30, 1), // old account, seen yesterday
      u("active", 2, 0), // new, seen today
      u("active", 40, 8), // not seen within 7 days
      u("pending", 1, null), // new, never seen
      u("disabled", 6.9, 6.9), // just inside both windows
      u("disabled", 7.1, 7.1), // just outside both
    ],
    now
  );
  assert.deepEqual(stats, { total: 6, active: 3, pending: 1, disabled: 2, active7d: 3, signups7d: 3 });
  assert.deepEqual(userStats([], now), { total: 0, active: 0, pending: 0, disabled: 0, active7d: 0, signups7d: 0 });
});

// --- admin env account ---------------------------------------------------------------------------

test("admin: login id comes from ADMIN_EMAIL, then ADMIN_USERNAME, then 'admin'", () => {
  assert.equal(adminLoginId(), "owner@example.com");
  assert.equal(isAdminLoginId("  OWNER@example.com "), true);
  assert.equal(isAdminLoginId("someone@example.com"), false);

  const r1 = setEnv({ ADMIN_EMAIL: undefined, ADMIN_USERNAME: "Boss" });
  assert.equal(adminLoginId(), "boss");
  r1();
  const r2 = setEnv({ ADMIN_EMAIL: "  ", ADMIN_USERNAME: undefined });
  assert.equal(adminLoginId(), "admin");
  assert.equal(isAdminLoginId("Admin"), true);
  r2();
  assert.deepEqual(adminSessionUser(), { id: "admin", email: "owner@example.com", name: "Admin", role: "admin" });
});

test("admin: verifyAdminLogin needs the right id AND password", () => {
  assert.equal(verifyAdminLogin("owner@example.com", "owner-password-123"), true);
  assert.equal(verifyAdminLogin(" Owner@Example.com ", "owner-password-123"), true);
  assert.equal(verifyAdminLogin("owner@example.com", "owner-password-12"), false);
  assert.equal(verifyAdminLogin("owner@example.com", "owner-password-1234"), false);
  assert.equal(verifyAdminLogin("owner@example.com", ""), false);
  assert.equal(verifyAdminLogin("other@example.com", "owner-password-123"), false);
  assert.equal(verifyAdminLogin("admin", "owner-password-123"), false);
  assert.equal(verifyAdminLogin("owner@example.com", undefined as unknown as string), false);
});

test("admin: production without ADMIN_PASSWORD disables admin login", () => {
  const r = setEnv({ ADMIN_PASSWORD: undefined, NODE_ENV: "production" });
  try {
    assert.equal(getAdminAccount(), null);
    assert.equal(verifyAdminLogin("owner@example.com", "admin"), false);
    assert.equal(verifyAdminLogin("owner@example.com", ""), false);
    assert.equal(adminSessionVersion(), null);
    // The id is still reserved, so nobody can sign up as the admin while it is disabled.
    assert.equal(isAdminLoginId("owner@example.com"), true);
  } finally {
    r();
  }
});

test("admin: development without ADMIN_PASSWORD falls back to admin / admin", () => {
  const r = setEnv({ ADMIN_PASSWORD: undefined, ADMIN_EMAIL: undefined, NODE_ENV: "development" });
  try {
    assert.deepEqual(getAdminAccount(), { loginId: "admin", password: "admin" });
    assert.equal(verifyAdminLogin("admin", "admin"), true);
    assert.equal(verifyAdminLogin("admin", "nope"), false);
  } finally {
    r();
  }
});

test("admin: session version is stable, and changes with ADMIN_PASSWORD", () => {
  const v1 = adminSessionVersion();
  assert.equal(typeof v1, "number");
  assert.ok(Number.isSafeInteger(v1));
  assert.equal(adminSessionVersion(), v1);

  const r = setEnv({ ADMIN_PASSWORD: "a-new-owner-password" });
  const v2 = adminSessionVersion();
  r();
  assert.notEqual(v2, v1);
  assert.equal(adminSessionVersion(), v1);
});

test("admin session epoch: folded into the version, bumped on sign-out, never throws when the KV is down", async () => {
  invalidateAdminEpochCache();
  assert.equal(await getAdminSessionEpoch(), 0);
  const v0 = adminSessionVersion(0);
  assert.equal(v0, adminSessionVersion(), "epoch 0 keeps the original derivation");

  assert.equal(await bumpAdminSessionEpoch(), true);
  assert.equal(await getAdminSessionEpoch(), 1);
  const v1 = adminSessionVersion(1);
  assert.notEqual(v1, v0, "cookies issued before the bump no longer match");
  assert.equal(await bumpAdminSessionEpoch(), true);
  assert.notEqual(adminSessionVersion(2), v1);

  // Another instance (fresh cache) reads the stored epoch.
  invalidateAdminEpochCache();
  assert.equal(await getAdminSessionEpoch(), 2);

  // Datastore down: last known value while cached…
  setKvForTests({
    get: async () => { throw new Error("kv down"); },
    incr: async () => { throw new Error("kv down"); },
  } as unknown as Kv);
  assert.equal(await getAdminSessionEpoch(Date.now() + 60_000), 2, "stale cache is kept");
  assert.equal(await bumpAdminSessionEpoch(), false, "bump reports failure instead of throwing");
  // …and 0 on a cold instance, so the owner can still sign in (version is still computable).
  invalidateAdminEpochCache();
  assert.equal(await getAdminSessionEpoch(), 0);
  assert.equal(typeof adminSessionVersion(await getAdminSessionEpoch()), "number");
  invalidateAdminEpochCache();
});

test("bumpSessionVersion: revokes the current session only (a stale cookie cannot keep signing the user out)", async () => {
  const user = await createUser({ email: "grace@example.com", name: "Grace", password: "nanoseconds-1" });
  assert.equal(user.sessionVersion, 1);
  const bumped = await bumpSessionVersion(user.id, 1);
  assert.equal(bumped?.sessionVersion, 2);
  assert.equal((await getUserById(user.id))?.sessionVersion, 2);
  // Replaying the old cookie's version changes nothing.
  assert.equal(await bumpSessionVersion(user.id, 1), null);
  assert.equal((await getUserById(user.id))?.sessionVersion, 2);
  assert.equal(await bumpSessionVersion("u_missing", 1), null);
});
