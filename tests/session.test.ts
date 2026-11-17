import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import {
  devDefaultsBlockRequest,
  devDefaultsInEffect,
  getSessionSecret,
  isLoopbackHost,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SEC,
  SessionConfigError,
  sessionCookieOptions,
  signSession,
  verifySession,
} from "../src/lib/auth/session.ts";
import { setEnv } from "./helpers.ts";

const USER = { uid: "u_abc", role: "user", email: "ada@example.com", v: 3 } as const;
const NOW = 1_800_000_000_000;

let restore: () => void = () => undefined;
const originalWarn = console.warn;
beforeEach(() => {
  restore = setEnv({ SESSION_SECRET: "unit-test-secret-0123456789abcdef", ADMIN_PASSWORD: undefined, NODE_ENV: "test" });
  console.warn = () => undefined;
});
afterEach(() => {
  restore();
  console.warn = originalWarn;
});

/** Signs an arbitrary body with the current secret — for forging "validly signed but wrong" tokens. */
function forge(payload: unknown): string {
  const body = Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${createHmac("sha256", getSessionSecret()).update(body).digest("base64url")}`;
}

test("sign → verify round-trips the payload with a 30-day expiry", () => {
  const token = signSession(USER, NOW);
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const payload = verifySession(token, NOW + 1000);
  assert.deepEqual(payload, {
    uid: "u_abc",
    role: "user",
    email: "ada@example.com",
    v: 3,
    iat: NOW / 1000,
    exp: NOW / 1000 + 30 * 24 * 60 * 60,
  });
  assert.equal(SESSION_MAX_AGE_SEC, 2_592_000);
  assert.equal(SESSION_COOKIE, "aimap_session");
});

test("verify rejects an expired token", () => {
  const token = signSession(USER, NOW);
  const expiry = NOW + SESSION_MAX_AGE_SEC * 1000;
  assert.ok(verifySession(token, expiry - 1));
  assert.equal(verifySession(token, expiry), null);
  assert.equal(verifySession(token, expiry + 86_400_000), null);
});

test("verify rejects a tampered payload or signature", () => {
  const token = signSession(USER, NOW);
  const [body, sig] = token.split(".");

  // Privilege escalation attempt: swap in an admin payload, keep the old signature.
  const evil = Buffer.from(JSON.stringify({ ...USER, uid: "admin", role: "admin", iat: NOW / 1000, exp: NOW / 1000 + 999 })).toString("base64url");
  assert.equal(verifySession(`${evil}.${sig}`, NOW), null);

  const flipped = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
  assert.equal(verifySession(`${flipped(body)}.${sig}`, NOW), null);
  assert.equal(verifySession(`${body}.${flipped(sig)}`, NOW), null);
  assert.equal(verifySession(`${body}.${sig.slice(0, -2)}`, NOW), null);
  assert.equal(verifySession(`${body}.`, NOW), null);
  assert.equal(verifySession(body, NOW), null);
  assert.equal(verifySession(`${token}.extra`, NOW), null);
});

test("verify rejects a token signed with a different secret", () => {
  const token = signSession(USER, NOW);
  const other = setEnv({ SESSION_SECRET: "a-completely-different-secret-value" });
  try {
    assert.equal(verifySession(token, NOW), null);
  } finally {
    other();
  }
  assert.ok(verifySession(token, NOW));
});

test("verify rejects missing / malformed input", () => {
  for (const bad of [undefined, null, "", ".", "..", "a.b", "not a token", "%%%.%%%", "a".repeat(5000)]) {
    assert.equal(verifySession(bad, NOW), null, String(bad).slice(0, 20));
  }
  assert.equal(verifySession(42 as unknown as string, NOW), null);
});

test("verify rejects validly signed payloads that are not well-formed sessions", () => {
  const good = { uid: "u_abc", role: "user", email: "a@b.co", iat: NOW / 1000, exp: NOW / 1000 + 60, v: 1 };
  assert.ok(verifySession(forge(good), NOW), "control: the forged good payload verifies");

  const bad: unknown[] = [
    "this is not json",
    "null",
    "[]",
    "42",
    { ...good, uid: 123 },
    { ...good, uid: "" },
    { ...good, uid: undefined },
    { ...good, role: "superuser" },
    { ...good, role: null },
    { ...good, email: 5 },
    { ...good, iat: "now" },
    { ...good, exp: String(NOW / 1000 + 60) },
    { ...good, exp: null },
    { ...good, v: "1" },
    { ...good, v: undefined },
    // The admin role is only valid on the admin uid, and the admin uid only with the admin role.
    { ...good, role: "admin" },
    { ...good, uid: "admin" },
  ];
  for (const payload of bad) {
    assert.equal(verifySession(forge(payload), NOW), null, JSON.stringify(payload));
  }
  assert.ok(verifySession(forge({ ...good, uid: "admin", role: "admin" }), NOW));
});

test("secret: SESSION_SECRET is used as-is and is never derived from ADMIN_PASSWORD", () => {
  const explicit = getSessionSecret();
  assert.equal(explicit.toString("utf8"), "unit-test-secret-0123456789abcdef");

  // ADMIN_PASSWORD has no influence on the key (every user holds a cookie + MAC, so a
  // password-derived key would allow offline guessing of the admin password).
  const r1 = setEnv({ ADMIN_PASSWORD: "admin-pass-one" });
  assert.deepEqual(getSessionSecret(), explicit);
  r1();

  // Without SESSION_SECRET, dev falls back to the fixed dev secret whatever ADMIN_PASSWORD is…
  const savedWarn = console.warn;
  console.warn = () => undefined;
  try {
    const a = setEnv({ SESSION_SECRET: undefined, ADMIN_PASSWORD: "admin-pass-one", NODE_ENV: "development" });
    const devA = getSessionSecret();
    a();
    const b = setEnv({ SESSION_SECRET: "   ", ADMIN_PASSWORD: "admin-pass-two", NODE_ENV: "development" });
    const devB = getSessionSecret();
    b();
    assert.deepEqual(devA, devB);
    assert.notDeepEqual(devA, explicit);
  } finally {
    console.warn = savedWarn;
  }

  // …and production with ADMIN_PASSWORD only fails closed (the old HKDF fallback is gone).
  const prod = setEnv({ SESSION_SECRET: undefined, ADMIN_PASSWORD: "legacy-prod-password", NODE_ENV: "production" });
  try {
    assert.throws(() => getSessionSecret(), SessionConfigError);
    assert.throws(() => signSession(USER, NOW), SessionConfigError);
  } finally {
    prod();
  }
});

test("secret: a SESSION_SECRET shorter than 32 characters is rejected in every environment", () => {
  const token = signSession(USER, NOW);
  for (const NODE_ENV of ["production", "development", "test"]) {
    const r = setEnv({ SESSION_SECRET: "x".repeat(31), NODE_ENV });
    try {
      assert.throws(() => getSessionSecret(), SessionConfigError, NODE_ENV);
      assert.throws(() => signSession(USER, NOW), SessionConfigError, NODE_ENV);
      assert.equal(verifySession(token, NOW), null, NODE_ENV);
    } finally {
      r();
    }
  }
  const ok = setEnv({ SESSION_SECRET: "y".repeat(32), NODE_ENV: "production" });
  try {
    assert.equal(getSessionSecret().length, 32);
    assert.ok(verifySession(signSession(USER, NOW), NOW));
  } finally {
    ok();
  }
});

test("dev defaults: only in effect outside production, and only honoured for loopback hosts", () => {
  const h = (host: string | null, forwarded?: string) =>
    new Headers({ ...(host === null ? {} : { host }), ...(forwarded ? { "x-forwarded-host": forwarded } : {}) });

  for (const host of ["localhost", "localhost:3000", "LOCALHOST:3000", "127.0.0.1", "127.0.0.1:8080", "[::1]", "[::1]:3000"]) {
    assert.equal(isLoopbackHost(host), true, host);
  }
  for (const host of ["", "example.com", "localhost.evil.com", "evil.localhost", "127.0.0.1.nip.io", "192.168.1.5:3000", "localhost:abc", "[::1]evil", "::1", null, undefined]) {
    assert.equal(isLoopbackHost(host), false, String(host));
  }

  const savedWarn = console.warn;
  console.warn = () => undefined;
  try {
    // Fully configured (the beforeEach env has SESSION_SECRET; add ADMIN_PASSWORD): nothing is blocked.
    const configured = setEnv({ ADMIN_PASSWORD: "a-real-admin-password", NODE_ENV: "development" });
    assert.equal(devDefaultsInEffect(), false);
    assert.equal(devDefaultsBlockRequest(h("example.com")), false);
    configured();

    for (const vars of [
      { SESSION_SECRET: undefined, ADMIN_PASSWORD: "a-real-admin-password" },
      { ADMIN_PASSWORD: undefined },
      { SESSION_SECRET: undefined, ADMIN_PASSWORD: undefined },
    ]) {
      const dev = setEnv({ ...vars, NODE_ENV: "development" });
      assert.equal(devDefaultsInEffect(), true);
      assert.equal(devDefaultsBlockRequest(h("localhost:3000")), false);
      assert.equal(devDefaultsBlockRequest(h("127.0.0.1:3000")), false);
      assert.equal(devDefaultsBlockRequest(h("example.com")), true);
      assert.equal(devDefaultsBlockRequest(h("abc.ngrok.app")), true);
      assert.equal(devDefaultsBlockRequest(h(null)), true);
      // A tunnel that rewrites Host to localhost still shows its public name here.
      assert.equal(devDefaultsBlockRequest(h("localhost:3000", "abc.ngrok.app")), true);
      assert.equal(devDefaultsBlockRequest(h("localhost:3000", "localhost:3000")), false);
      dev();
    }

    // Production never relies on dev defaults (it fails closed instead), so nothing is blocked here.
    const prod = setEnv({ SESSION_SECRET: undefined, ADMIN_PASSWORD: undefined, NODE_ENV: "production" });
    assert.equal(devDefaultsInEffect(), false);
    assert.equal(devDefaultsBlockRequest(h("example.com")), false);
    prod();
  } finally {
    console.warn = savedWarn;
  }
});

test("secret: development with nothing set uses a fixed dev secret and warns", () => {
  const warnings: string[] = [];
  console.warn = (msg: string) => void warnings.push(msg);
  const r = setEnv({ SESSION_SECRET: undefined, ADMIN_PASSWORD: undefined, NODE_ENV: "development" });
  try {
    const a = getSessionSecret();
    const b = getSessionSecret();
    assert.deepEqual(a, b);
    const token = signSession(USER, NOW);
    assert.ok(verifySession(token, NOW));
    assert.ok(warnings.length <= 1, "warns at most once per process");
  } finally {
    r();
  }
});

test("secret: production without SESSION_SECRET fails closed", () => {
  const token = signSession(USER, NOW);
  const dev = setEnv({ SESSION_SECRET: undefined, ADMIN_PASSWORD: undefined, NODE_ENV: "development" });
  const devToken = signSession(USER, NOW);
  dev();

  const r = setEnv({ SESSION_SECRET: undefined, ADMIN_PASSWORD: undefined, NODE_ENV: "production" });
  try {
    assert.throws(() => getSessionSecret(), SessionConfigError);
    assert.throws(() => signSession(USER, NOW), SessionConfigError);
    // Nothing verifies — neither a token from the configured secret nor one from the dev secret.
    assert.equal(verifySession(token, NOW), null);
    assert.equal(verifySession(devToken, NOW), null);
  } finally {
    r();
  }
});

test("cookie options: httpOnly, lax, path=/, 30 days; secure only in production", () => {
  assert.deepEqual(sessionCookieOptions(), { httpOnly: true, sameSite: "lax", path: "/", secure: false, maxAge: 2_592_000 });
  const r = setEnv({ NODE_ENV: "production" });
  try {
    assert.equal(sessionCookieOptions().secure, true);
  } finally {
    r();
  }
});
