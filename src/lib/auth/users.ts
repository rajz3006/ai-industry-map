// User accounts on the KV, plus the env-defined admin account (which is never stored, so the
// owner can always sign in even when the datastore is down or empty).
//
// Keys: user:{id} → UserRecord · user-email:{email} → id (claimed with nx) · users → set of ids.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getKv } from "../store/kv.ts";
import { hashPassword } from "./password.ts";
import { ADMIN_UID, getSessionSecret, isProduction, warnOnce } from "./session.ts";
import { NAME_MAX_LENGTH } from "./tabs.ts";
import type { PublicUser, SessionUser, StoredRole, UserRecord, UserStats, UserStatus } from "./types.ts";

const USERS_SET = "users";
const userKey = (id: string) => `user:${id}`;
const emailKey = (email: string) => `user-email:${email}`;

export type UserErrorCode = "exists" | "invalid";
export class UserError extends Error {
  code: UserErrorCode;
  constructor(code: UserErrorCode, message: string) {
    super(message);
    this.name = "UserError";
    this.code = code;
  }
}

// --- validation ---------------------------------------------------------------------------------

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const EMAIL_MAX_LENGTH = 254;

/**
 * Shape check only — there is no mail provider, so addresses are never verified. Printable ASCII
 * only: an email is an account's identity and is shown in the admin console, so look-alike
 * Unicode letters and invisible characters (which would let two "identical" addresses coexist)
 * are refused rather than normalised.
 */
export function isValidEmail(email: unknown): email is string {
  if (typeof email !== "string" || email.length > EMAIL_MAX_LENGTH + 20) return false;
  const e = normalizeEmail(email);
  return e.length <= EMAIL_MAX_LENGTH && /^[\x21-\x7e]+$/.test(e) && /^[^@]+@[^@]+\.[^@]+$/.test(e);
}

/**
 * Display name: NFC-normalised, with control (Cc) and format (Cf — zero-width, bidi overrides…)
 * characters removed BEFORE trimming and the 1–80 length check, so a name cannot be padded with
 * invisible characters or reorder the text around it in the admin console. Null when the result
 * is empty or too long.
 */
export function cleanName(name: unknown): string | null {
  if (typeof name !== "string" || name.length > NAME_MAX_LENGTH * 8) return null;
  const cleaned = name
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim();
  return cleaned.length >= 1 && cleaned.length <= NAME_MAX_LENGTH ? cleaned : null;
}

// --- admin env account --------------------------------------------------------------------------

/** Admin login id: ADMIN_EMAIL, else legacy ADMIN_USERNAME, else "admin". Lower-cased. */
export function adminLoginId(): string {
  return (process.env.ADMIN_EMAIL?.trim() || process.env.ADMIN_USERNAME?.trim() || "admin").toLowerCase();
}

/** True when `id` is the admin's login id (sign-up must refuse it; login routes it to the env check). */
export function isAdminLoginId(id: string): boolean {
  return normalizeEmail(id) === adminLoginId();
}

/**
 * The admin credentials, read from the environment at call time. Production without
 * ADMIN_PASSWORD → null (admin login disabled). Dev without it → admin / "admin" plus a warning,
 * so a fresh checkout is usable without any setup.
 */
export function getAdminAccount(): { loginId: string; password: string } | null {
  const password = process.env.ADMIN_PASSWORD;
  if (password) return { loginId: adminLoginId(), password };
  if (isProduction()) return null;
  warnOnce("dev-admin", `[auth] ADMIN_PASSWORD not set — dev admin login is "${adminLoginId()}" / "admin".`);
  return { loginId: adminLoginId(), password: "admin" };
}

function sha256(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

/** Constant-time check of an admin login attempt (both sides hashed so lengths never differ). */
export function verifyAdminLogin(loginId: string, password: string): boolean {
  const account = getAdminAccount();
  if (!account || typeof loginId !== "string" || typeof password !== "string") return false;
  const idOk = timingSafeEqual(sha256(normalizeEmail(loginId)), sha256(account.loginId));
  const passOk = timingSafeEqual(sha256(password), sha256(account.password));
  return idOk && passOk;
}

/**
 * The `v` an admin cookie must carry: 48 bits of HMAC(session secret, ADMIN_PASSWORD + epoch).
 * Changing the admin password changes it, and so does bumping the admin session epoch (admin
 * sign-out) — either invalidates every admin cookie issued before. Epoch 0 keeps the original
 * derivation, so cookies issued before the epoch existed stay valid until the first sign-out.
 * Null when admin login is disabled or no session secret is available.
 */
export function adminSessionVersion(epoch: number = 0): number | null {
  const account = getAdminAccount();
  if (!account) return null;
  try {
    const material = epoch > 0 ? `admin-session-v2:${epoch}:${account.password}` : `admin-session-v1:${account.password}`;
    const digest = createHmac("sha256", getSessionSecret()).update(material).digest();
    return digest.readUIntBE(0, 6);
  } catch {
    return null;
  }
}

// --- admin session epoch ------------------------------------------------------------------------
// The admin account has no stored record, so "sign the admin out everywhere" needs its own
// counter: one KV number that is folded into the admin cookie's `v`.
//
// The owner must never be locked out, so every failure degrades instead of throwing: when the KV
// cannot be read the last value this instance saw is used, else 0. Consequences (accepted):
// during a datastore outage on a cold instance an admin has to sign in again, and an admin
// cookie that was signed out at epoch 0→1 is accepted again until the datastore is back.

const ADMIN_EPOCH_KEY = "admin:session-epoch";
const ADMIN_EPOCH_CACHE_MS = 30_000;
interface EpochCache {
  value: number;
  at: number;
}
const EPOCH_GLOBAL_KEY = "__aimapAdminEpoch";
function epochCache(): EpochCache {
  const g = globalThis as unknown as Record<string, EpochCache | undefined>;
  return (g[EPOCH_GLOBAL_KEY] ??= { value: 0, at: Number.NEGATIVE_INFINITY });
}

/** Tests / env changes: forget the cached epoch. */
export function invalidateAdminEpochCache(): void {
  const c = epochCache();
  c.value = 0;
  c.at = Number.NEGATIVE_INFINITY;
}

/** Current admin session epoch (cached ≤ 30 s per instance). Never throws. */
export async function getAdminSessionEpoch(nowMs: number = Date.now()): Promise<number> {
  const c = epochCache();
  if (nowMs - c.at < ADMIN_EPOCH_CACHE_MS) return c.value;
  try {
    const stored = await getKv().get<unknown>(ADMIN_EPOCH_KEY);
    c.value = typeof stored === "number" && Number.isFinite(stored) && stored > 0 ? Math.floor(stored) : 0;
    c.at = nowMs;
  } catch (err) {
    console.warn("[auth] Could not read the admin session epoch, using the last known value:", err instanceof Error ? err.message : err);
  }
  return c.value;
}

/**
 * Invalidates every admin cookie issued so far (admin sign-out). Returns false when the
 * datastore could not be written — the caller still clears the browser's cookie.
 */
export async function bumpAdminSessionEpoch(nowMs: number = Date.now()): Promise<boolean> {
  try {
    const next = await getKv().incr(ADMIN_EPOCH_KEY);
    const c = epochCache();
    c.value = next;
    c.at = nowMs;
    return true;
  } catch (err) {
    console.warn("[auth] Could not bump the admin session epoch:", err instanceof Error ? err.message : err);
    return false;
  }
}

export function adminSessionUser(): SessionUser {
  return { id: ADMIN_UID, email: adminLoginId(), name: "Admin", role: "admin" };
}

// --- stored users -------------------------------------------------------------------------------

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    lastSeenAt: user.lastSeenAt,
    loginCount: user.loginCount,
  };
}

export function toSessionUser(user: UserRecord): SessionUser {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

export interface CreateUserInput {
  email: string;
  name: string;
  password: string;
  role?: StoredRole;
  status?: UserStatus;
}

/**
 * Creates an account. Race-safe: the record is written under a fresh random id first, then the
 * email is claimed with `nx`; whoever loses the claim deletes its record and gets
 * UserError("exists"). Because the claim comes last, the email index never points at a missing
 * record. Throws UserError("invalid") for a bad email/name or the admin's login id.
 */
export async function createUser(input: CreateUserInput): Promise<UserRecord> {
  if (!isValidEmail(input.email)) throw new UserError("invalid", "Enter a valid email address.");
  const email = normalizeEmail(input.email);
  const name = cleanName(input.name);
  if (!name) throw new UserError("invalid", `Name must be 1–${NAME_MAX_LENGTH} characters.`);
  if (isAdminLoginId(email)) throw new UserError("exists", "An account with this email already exists.");

  const kv = getKv();
  // Cheap early exit before paying for scrypt; the nx claim below is what actually decides.
  if (await kv.get<string>(emailKey(email))) {
    throw new UserError("exists", "An account with this email already exists.");
  }

  const user: UserRecord = {
    id: `u_${randomBytes(12).toString("hex")}`,
    email,
    name,
    passwordHash: await hashPassword(input.password),
    role: input.role ?? "user",
    status: input.status ?? "active",
    createdAt: Date.now(),
    lastLoginAt: null,
    lastSeenAt: null,
    loginCount: 0,
    sessionVersion: 1,
  };

  await kv.set(userKey(user.id), user);
  let claimed = false;
  try {
    claimed = await kv.set(emailKey(email), user.id, { nx: true });
    if (claimed) await kv.sadd(USERS_SET, user.id);
  } catch (err) {
    // Half-created account: undo what we can so the email is not stuck as "taken".
    await kv.del(userKey(user.id), ...(claimed ? [emailKey(email)] : [])).catch(() => undefined);
    throw err;
  }
  if (!claimed) {
    await kv.del(userKey(user.id));
    throw new UserError("exists", "An account with this email already exists.");
  }
  return user;
}

export async function getUserById(id: string): Promise<UserRecord | null> {
  if (!id || id === ADMIN_UID) return null;
  return getKv().get<UserRecord>(userKey(id));
}

export async function getUserByEmail(email: string): Promise<UserRecord | null> {
  if (typeof email !== "string") return null;
  const kv = getKv();
  const id = await kv.get<string>(emailKey(normalizeEmail(email)));
  if (typeof id !== "string") return null;
  return kv.get<UserRecord>(userKey(id));
}

/** Every stored user, newest first. */
export async function listUsers(): Promise<UserRecord[]> {
  const kv = getKv();
  const ids = await kv.smembers(USERS_SET);
  if (ids.length === 0) return [];
  const records = await kv.mget<UserRecord>(ids.map(userKey));
  return records
    .filter((u): u is UserRecord => u !== null && typeof u === "object" && typeof u.id === "string")
    .sort((a, b) => b.createdAt - a.createdAt || a.email.localeCompare(b.email));
}

export interface UserPatch {
  role?: StoredRole;
  status?: UserStatus;
  /** Already validated/trimmed by the caller (cleanName). */
  name?: string;
  /** New plaintext password, already validated by the caller (validatePassword). */
  password?: string;
}

/**
 * Applies a patch and returns the updated record, or null when the user does not exist.
 * sessionVersion is bumped when status or password actually changes, which signs the user out
 * everywhere (their cookies carry the old version). A role change deliberately does NOT bump it:
 * the guard resolves the role from the live record, so a promotion/demotion applies within the
 * guard's ~30 s user cache without forcing the person to sign in again.
 */
export async function updateUser(id: string, patch: UserPatch): Promise<UserRecord | null> {
  const kv = getKv();
  const user = await getUserById(id);
  if (!user) return null;
  let bump = false;
  if (patch.role !== undefined && patch.role !== user.role) {
    user.role = patch.role;
  }
  if (patch.status !== undefined && patch.status !== user.status) {
    user.status = patch.status;
    bump = true;
  }
  if (patch.name !== undefined) user.name = patch.name;
  if (patch.password !== undefined) {
    user.passwordHash = await hashPassword(patch.password);
    bump = true;
  }
  if (bump) user.sessionVersion += 1;
  await kv.set(userKey(id), user);
  return user;
}

/**
 * Invalidates every cookie issued to this user (sign-out, also on their other devices) — but
 * only if `expectedVersion` is still current, so replaying an already-revoked cookie cannot be
 * used to keep signing the real user out. Returns the updated record, or null when nothing changed.
 */
export async function bumpSessionVersion(id: string, expectedVersion: number): Promise<UserRecord | null> {
  const user = await getUserById(id);
  if (!user || user.sessionVersion !== expectedVersion) return null;
  user.sessionVersion += 1;
  await getKv().set(userKey(id), user);
  return user;
}

/** Removes the record, the email index and the set membership. False when there was no such user. */
export async function deleteUser(id: string): Promise<boolean> {
  const kv = getKv();
  const user = await getUserById(id);
  await kv.srem(USERS_SET, id);
  if (!user) return false;
  await kv.del(userKey(id), emailKey(user.email));
  return true;
}

/** Login bookkeeping: lastLoginAt, lastSeenAt, loginCount. */
export async function recordLogin(id: string, nowMs: number = Date.now()): Promise<UserRecord | null> {
  const user = await getUserById(id);
  if (!user) return null;
  user.lastLoginAt = nowMs;
  user.lastSeenAt = nowMs;
  user.loginCount += 1;
  await getKv().set(userKey(id), user);
  return user;
}

/** Re-reads the record before writing so a concurrent admin edit is not overwritten by a stale copy. */
export async function touchLastSeen(id: string, nowMs: number = Date.now()): Promise<UserRecord | null> {
  const user = await getUserById(id);
  if (!user) return null;
  user.lastSeenAt = nowMs;
  await getKv().set(userKey(id), user);
  return user;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function userStats(users: readonly Pick<UserRecord, "status" | "createdAt" | "lastSeenAt">[], nowMs: number = Date.now()): UserStats {
  const since = nowMs - WEEK_MS;
  const stats: UserStats = { total: users.length, active: 0, pending: 0, disabled: 0, active7d: 0, signups7d: 0 };
  for (const u of users) {
    if (u.status === "active") stats.active += 1;
    else if (u.status === "pending") stats.pending += 1;
    else if (u.status === "disabled") stats.disabled += 1;
    if (u.lastSeenAt !== null && u.lastSeenAt >= since) stats.active7d += 1;
    if (u.createdAt >= since) stats.signups7d += 1;
  }
  return stats;
}
