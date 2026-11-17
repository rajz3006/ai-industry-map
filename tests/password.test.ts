import assert from "node:assert/strict";
import { test } from "node:test";
import { dummyVerify, hashPassword, validatePassword, verifyPassword } from "../src/lib/auth/password.ts";

test("hashPassword: produces scrypt$N$r$p$salt$hash with the contract parameters", async () => {
  const hash = await hashPassword("correct horse battery staple");
  const parts = hash.split("$");
  assert.equal(parts.length, 6);
  assert.deepEqual(parts.slice(0, 4), ["scrypt", "16384", "8", "1"]);
  assert.equal(Buffer.from(parts[4], "base64").length, 16);
  assert.equal(Buffer.from(parts[5], "base64").length, 64);
});

test("hashPassword: salts — same password hashes differently, both verify", async () => {
  const [a, b] = await Promise.all([hashPassword("hunter2hunter2"), hashPassword("hunter2hunter2")]);
  assert.notEqual(a, b);
  assert.equal(await verifyPassword("hunter2hunter2", a), true);
  assert.equal(await verifyPassword("hunter2hunter2", b), true);
});

test("verifyPassword: rejects a wrong password", async () => {
  const hash = await hashPassword("right-password");
  assert.equal(await verifyPassword("wrong-password", hash), false);
  assert.equal(await verifyPassword("", hash), false);
  assert.equal(await verifyPassword("right-password ", hash), false);
});

test("verifyPassword: handles unicode and long passwords", async () => {
  const pw = "pä$$wörd-🔐-" + "x".repeat(180);
  const hash = await hashPassword(pw);
  assert.equal(await verifyPassword(pw, hash), true);
  assert.equal(await verifyPassword(pw.slice(0, -1), hash), false);
});

test("verifyPassword: malformed stored hashes are false, never a throw", async () => {
  const good = await hashPassword("some-password");
  const [, n, r, p, salt, key] = good.split("$");
  const malformed = [
    "",
    "plaintext",
    "scrypt",
    "scrypt$16384$8$1",
    `bcrypt$${n}$${r}$${p}$${salt}$${key}`,
    `scrypt$${n}$${r}$${p}$${salt}`,
    `scrypt$${n}$${r}$${p}$${salt}$${key}$extra`,
    `scrypt$abc$${r}$${p}$${salt}$${key}`,
    `scrypt$0$${r}$${p}$${salt}$${key}`,
    `scrypt$16385$${r}$${p}$${salt}$${key}`, // not a power of two
    `scrypt$1073741824$${r}$${p}$${salt}$${key}`, // absurd cost
    `scrypt$${n}$0$${p}$${salt}$${key}`,
    `scrypt$${n}$${r}$999$${salt}$${key}`,
    `scrypt$${n}$${r}$${p}$$${key}`, // empty salt
    `scrypt$${n}$${r}$${p}$${salt}$`, // empty hash
    `scrypt$${n}$${r}$${p}$${salt}$!!!!`,
  ];
  for (const stored of malformed) {
    assert.equal(await verifyPassword("some-password", stored), false, stored);
  }
  // Wrong runtime types (e.g. a corrupted record) are also just "no".
  assert.equal(await verifyPassword("some-password", undefined as unknown as string), false);
  assert.equal(await verifyPassword(null as unknown as string, good), false);
});

test("verifyPassword: a hash with different (valid) parameters still verifies", async () => {
  // Parameters travel with the hash, so raising the defaults later must not break old accounts.
  const { scryptSync } = await import("node:crypto");
  const salt = Buffer.from("0123456789abcdef");
  const key = scryptSync("legacy-password", salt, 32, { N: 1024, r: 8, p: 1 });
  const stored = `scrypt$1024$8$1$${salt.toString("base64")}$${key.toString("base64")}`;
  assert.equal(await verifyPassword("legacy-password", stored), true);
  assert.equal(await verifyPassword("legacy-passw0rd", stored), false);
});

test("validatePassword: enforces 8–200 characters", () => {
  assert.equal(validatePassword("12345678"), null);
  assert.equal(validatePassword("x".repeat(200)), null);
  assert.match(validatePassword("1234567") ?? "", /at least 8/);
  assert.match(validatePassword("x".repeat(201)) ?? "", /at most 200/);
  assert.match(validatePassword(undefined) ?? "", /required/);
  assert.match(validatePassword(12345678) ?? "", /required/);
});

test("dummyVerify: resolves without throwing for any input", async () => {
  await dummyVerify("whatever");
  await dummyVerify("");
});
