// Stateless signed session cookie: base64url(JSON payload) + "." + base64url(HMAC-SHA256).
// Verifying needs only the secret (no datastore), which is what lets src/proxy.ts gate every
// request cheaply. Revocation is layered on top by the guards via the payload's `v` field.
// No `next/*` imports: this module is shared by the proxy, route handlers and node unit tests.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Role } from "./types.ts";

export const SESSION_COOKIE = "aimap_session";
export const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;
export const ADMIN_UID = "admin";
/**
 * Where to send a browser whose cookie is validly signed but no longer maps to a live user
 * (disabled, deleted, password changed). The proxy normally bounces signed-in users away from
 * /login; `reauth=1` tells it to clear the stale cookie and show the form instead — without it
 * the page and the proxy would redirect to each other forever.
 */
export const REAUTH_LOGIN_PATH = "/login?reauth=1";

export interface SessionPayload {
  uid: string;
  role: Role;
  email: string;
  /** Issued-at / expiry, epoch SECONDS. */
  iat: number;
  exp: number;
  /** Stored users: their sessionVersion. Admin: a number derived from the current ADMIN_PASSWORD. */
  v: number;
}

export class SessionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionConfigError";
  }
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

const DEV_SECRET = "aimap-dev-only-session-secret-do-not-use-in-production";
const warned = new Set<string>();
/** console.warn once per process per topic (dev defaults would otherwise spam every request). */
export function warnOnce(topic: string, message: string): void {
  if (warned.has(topic)) return;
  warned.add(topic);
  console.warn(message);
}

export const SESSION_SECRET_MIN_LENGTH = 32;

/**
 * HMAC key, resolved at call time (tests and env changes take effect immediately):
 * - SESSION_SECRET set: must be at least 32 characters, in every environment — a shorter one
 *   throws (fail closed) rather than signing cookies with a guessable key.
 * - not set, production: throws. Verification then rejects every cookie and nothing can be signed.
 * - not set, outside production: a fixed dev secret (only honoured for localhost requests — see
 *   devDefaultsInEffect / the proxy).
 *
 * There is deliberately NO fallback that derives the key from ADMIN_PASSWORD: every signed-up
 * user holds a cookie and its MAC, so a password-derived key would let any of them guess the
 * admin password offline.
 */
export function getSessionSecret(): Buffer {
  const explicit = process.env.SESSION_SECRET?.trim();
  if (explicit) {
    if (explicit.length < SESSION_SECRET_MIN_LENGTH) {
      throw new SessionConfigError(
        `Sign-in is not configured: SESSION_SECRET must be at least ${SESSION_SECRET_MIN_LENGTH} characters (e.g. \`openssl rand -base64 48\`).`
      );
    }
    return Buffer.from(explicit, "utf8");
  }
  if (isProduction()) {
    throw new SessionConfigError(
      `Sign-in is not configured: set SESSION_SECRET (at least ${SESSION_SECRET_MIN_LENGTH} random characters) in the environment.`
    );
  }
  warnOnce("dev-secret", "[auth] SESSION_SECRET not set — using a fixed dev-only session secret (localhost requests only).");
  return Buffer.from(DEV_SECRET, "utf8");
}

/**
 * True when this process is running on a development default that anyone could know: the fixed
 * dev session secret (no SESSION_SECRET) or the admin / "admin" login (no ADMIN_PASSWORD).
 * Never true in production, where both of those fail closed instead.
 */
export function devDefaultsInEffect(): boolean {
  if (isProduction()) return false;
  return !process.env.SESSION_SECRET?.trim() || !process.env.ADMIN_PASSWORD;
}

/** Host header value → true for localhost, 127.0.0.1 and [::1], with or without a port. */
export function isLoopbackHost(host: string | null | undefined): boolean {
  if (typeof host !== "string") return false;
  const h = host.trim().toLowerCase();
  if (!h) return false;
  const name = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0];
  const rest = h.startsWith("[") ? h.slice(name.length) : h.slice(name.length);
  if (rest !== "" && !/^:\d{1,5}$/.test(rest)) return false;
  return name === "localhost" || name === "127.0.0.1" || name === "[::1]";
}

/**
 * The dev defaults are for the developer's own machine. A dev server reached through a tunnel or
 * a LAN address would otherwise expose admin / admin and forgeable cookies to whoever has the
 * URL, so such requests are refused (403 by the proxy) until real credentials are configured.
 * `x-forwarded-host` is checked as well because some tunnels rewrite Host to localhost.
 */
export function devDefaultsBlockRequest(headers: { get(name: string): string | null }): boolean {
  if (!devDefaultsInEffect()) return false;
  if (!isLoopbackHost(headers.get("host"))) return true;
  const forwarded = headers.get("x-forwarded-host");
  return forwarded !== null && !forwarded.split(",").every((h) => isLoopbackHost(h));
}

function mac(body: string, secret: Buffer): Buffer {
  return createHmac("sha256", secret).update(body).digest();
}

/** Signs a session for `SESSION_MAX_AGE_SEC`. Throws SessionConfigError when no secret is available. */
export function signSession(
  data: { uid: string; role: Role; email: string; v: number },
  nowMs: number = Date.now()
): string {
  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = {
    uid: data.uid,
    role: data.role,
    email: data.email,
    iat,
    exp: iat + SESSION_MAX_AGE_SEC,
    v: data.v,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${mac(body, getSessionSecret()).toString("base64url")}`;
}

const ROLES: readonly string[] = ["admin", "member", "user"];
const B64URL = /^[A-Za-z0-9_-]+$/;

/**
 * Returns the payload only for a token with a valid signature, well-formed fields and an expiry
 * in the future; null for everything else (never throws — a missing production secret also
 * yields null).
 */
export function verifySession(token: string | null | undefined, nowMs: number = Date.now()): SessionPayload | null {
  if (typeof token !== "string" || token.length === 0 || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!B64URL.test(body) || !B64URL.test(sig)) return null;

  let secret: Buffer;
  try {
    secret = getSessionSecret();
  } catch {
    return null;
  }
  const expected = mac(body, secret);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const p = parsed as Record<string, unknown>;
  if (typeof p.uid !== "string" || p.uid.length === 0) return null;
  if (typeof p.role !== "string" || !ROLES.includes(p.role)) return null;
  if (typeof p.email !== "string") return null;
  if (typeof p.iat !== "number" || !Number.isFinite(p.iat)) return null;
  if (typeof p.exp !== "number" || !Number.isFinite(p.exp)) return null;
  if (typeof p.v !== "number" || !Number.isFinite(p.v)) return null;
  // The admin role exists only on the env-defined admin uid, and vice versa.
  if ((p.uid === ADMIN_UID) !== (p.role === "admin")) return null;
  if (p.exp * 1000 <= nowMs) return null;
  return { uid: p.uid, role: p.role as Role, email: p.email, iat: p.iat, exp: p.exp, v: p.v };
}

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: "lax";
  path: "/";
  secure: boolean;
  maxAge: number;
}

/** Options for `response.cookies.set(SESSION_COOKIE, token, …)`. `secure` only in production so http://localhost works. */
export function sessionCookieOptions(): SessionCookieOptions {
  return { httpOnly: true, sameSite: "lax", path: "/", secure: isProduction(), maxAge: SESSION_MAX_AGE_SEC };
}
