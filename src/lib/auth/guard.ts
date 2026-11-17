// Server-side enforcement used by every API route and server component. The proxy only proves
// "this browser holds a validly signed, unexpired cookie"; the guards here turn that cookie into
// a LIVE user (still exists, still active, same sessionVersion, current role) and check the tab
// entitlement, so a role change / disable / password reset takes effect without re-login.
// This is the only file under src/lib/auth that imports from `next/*`.

import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { hasJsonContentType } from "./body.ts";
import { getConfig } from "./config.ts";
import { localRateLimit, rateLimit, type RateLimitResult } from "./rateLimit.ts";
import {
  ADMIN_UID,
  SESSION_COOKIE,
  sessionCookieOptions,
  signSession,
  verifySession,
} from "./session.ts";
import { tabsForRole } from "./tabs.ts";
import type { SessionInfo, SessionUser, TabKey, UserRecord } from "./types.ts";
import {
  adminSessionUser,
  adminSessionVersion,
  getAdminSessionEpoch,
  getUserById,
  toSessionUser,
  touchLastSeen,
} from "./users.ts";

const NO_STORE = "private, no-store";
const USER_CACHE_TTL_MS = 30_000;
// How much longer than USER_CACHE_TTL_MS a cached record may stand in while the datastore cannot
// be reached. Long enough to ride out a blip, short enough that a user the admin disabled (or a
// session that was signed out) does not keep working for the whole of a long outage.
const USER_STALE_GRACE_MS = 5 * 60_000;
const LAST_SEEN_INTERVAL_MS = 5 * 60_000;

// --- responses ----------------------------------------------------------------------------------

/** JSON `{ error }` with `Cache-Control: private, no-store`. */
export function jsonError(message: string, status: number, headers?: Record<string, string>): NextResponse {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": NO_STORE, ...headers } });
}

/**
 * Forces `Cache-Control: private, no-store` (overriding whatever the handler set): a CDN or
 * browser cache hit would otherwise serve one user's entitled response to another.
 */
export function noStore<R extends Response>(res: R): R | Response {
  try {
    res.headers.set("Cache-Control", NO_STORE);
    return res;
  } catch {
    // Immutable headers (e.g. a passed-through fetch() response): rebuild with our own.
    const headers = new Headers(res.headers);
    headers.set("Cache-Control", NO_STORE);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

// --- CSRF ---------------------------------------------------------------------------------------

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF defence in depth next to the sameSite=lax cookie, applied to every mutating request
 * (withAuth and the three public auth routes call it). Returns the refusal, or null to proceed.
 *
 * 1. `Content-Type: application/json` is required (415 otherwise), body or no body. A cross-site
 *    HTML form cannot send that type, and a cross-site fetch() cannot set it without a CORS
 *    preflight this app never answers — which closes the gap left by rule 2 for requests that
 *    arrive without an Origin header.
 * 2. An Origin header naming a different host than the one the request was sent to → 403.
 */
export function checkOrigin(req: NextRequest): NextResponse | null {
  if (!MUTATING.has(req.method.toUpperCase())) return null;
  if (!hasJsonContentType(req.headers)) {
    return jsonError("Unsupported content type: send Content-Type: application/json.", 415);
  }
  const origin = req.headers.get("origin");
  if (origin === null) return null;
  const host = req.headers.get("host")?.toLowerCase();
  let originHost: string | null = null;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    /* "null" or garbage → refused below */
  }
  if (!host || !originHost || originHost !== host) return jsonError("Cross-site request refused.", 403);
  return null;
}

// --- live user ----------------------------------------------------------------------------------

// On globalThis: `next dev` may load this module once per route bundle, and invalidateUserCache()
// called from the admin route has to clear the copy the other routes read.
interface CachedUser {
  user: UserRecord | null;
  at: number;
}
const GLOBAL_KEY = "__aimapUserCache";
function userCache(): Map<string, CachedUser> {
  const g = globalThis as unknown as Record<string, Map<string, CachedUser> | undefined>;
  return (g[GLOBAL_KEY] ??= new Map<string, CachedUser>());
}

/** Drop the ≤30 s cached copy of one user (or all) so an edit made on this instance applies at once. */
export function invalidateUserCache(id?: string): void {
  if (id === undefined) userCache().clear();
  else userCache().delete(id);
}

async function liveUser(id: string): Promise<UserRecord | null> {
  const cache = userCache();
  const hit = cache.get(id);
  const now = Date.now();
  if (hit && now - hit.at < USER_CACHE_TTL_MS) return hit.user;
  let user: UserRecord | null;
  try {
    user = await getUserById(id);
  } catch (err) {
    // Datastore blip: keep already-verified users working on the last known record rather than
    // signing everyone out — but only for a bounded time (see USER_STALE_GRACE_MS). With nothing
    // cached, or a copy that is too old to vouch for, propagate → the caller answers 503.
    if (hit && now - hit.at < USER_CACHE_TTL_MS + USER_STALE_GRACE_MS) return hit.user;
    throw err;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(id, { user, at: now });
  return user;
}

/**
 * The signed-in user, or null. Cookie → signature/expiry check → live check: stored users must
 * still exist, be `active` and carry the cookie's sessionVersion (role comes from the live
 * record, not the cookie); the admin cookie must match the current ADMIN_PASSWORD.
 * Pass `req` in route handlers / the proxy; omit it in server components (uses `cookies()`).
 * Throws only when the datastore is unreachable AND there is no cached copy of the user younger
 * than USER_CACHE_TTL_MS + USER_STALE_GRACE_MS.
 */
export async function getSessionUser(req?: NextRequest): Promise<SessionUser | null> {
  const token = req ? req.cookies.get(SESSION_COOKIE)?.value : (await cookies()).get(SESSION_COOKIE)?.value;
  const payload = verifySession(token);
  if (!payload) return null;

  if (payload.uid === ADMIN_UID) {
    // The epoch read never throws (KV down → last known value, else 0): the owner is never
    // locked out by the datastore.
    const version = adminSessionVersion(await getAdminSessionEpoch());
    return version !== null && payload.v === version ? adminSessionUser() : null;
  }

  let user = await liveUser(payload.uid);
  if (!user || user.status !== "active" || user.sessionVersion !== payload.v) return null;

  const now = Date.now();
  if (user.lastSeenAt === null || now - user.lastSeenAt > LAST_SEEN_INTERVAL_MS) {
    // Stamp the cached copy first so parallel requests do not all write; the KV write itself is
    // best-effort bookkeeping and must never fail the request.
    user.lastSeenAt = now;
    try {
      const fresh = await touchLastSeen(user.id, now);
      if (fresh) {
        userCache().set(user.id, { user: fresh, at: now });
        if (fresh.status !== "active" || fresh.sessionVersion !== payload.v) return null;
        user = fresh;
      }
    } catch (err) {
      console.warn("[auth] Could not update lastSeenAt:", err instanceof Error ? err.message : err);
    }
  }
  return toSessionUser(user);
}

/** Tabs this user may open right now (admin: all; others: their role's row of the matrix). */
export async function allowedTabs(user: SessionUser): Promise<TabKey[]> {
  return tabsForRole(user.role, await getConfig());
}

/** Everything the client shell needs; null when not signed in. Same shape as GET /api/auth/session. */
export async function getSessionInfo(req?: NextRequest): Promise<SessionInfo | null> {
  const user = await getSessionUser(req);
  if (!user) return null;
  const config = await getConfig();
  return { user, tabs: tabsForRole(user.role, config), quoteRefreshMs: config.quoteRefreshMs };
}

// --- require* -----------------------------------------------------------------------------------

export interface AccessOptions {
  /** Admin only. Wins over every other option. */
  admin?: boolean;
  /** Entitled to ANY of these tabs. */
  tabs?: TabKey | TabKey[];
  /** Entitled to at least one tab of any kind (stock-drawer routes shared by every tab). */
  anyTab?: boolean;
  /** Any signed-in, active user — even one with no tabs. */
  anyUser?: boolean;
}

const FORBIDDEN = "You do not have access to this feature.";

async function resolveUser(req?: NextRequest): Promise<SessionUser | NextResponse> {
  let user: SessionUser | null;
  try {
    user = await getSessionUser(req);
  } catch (err) {
    console.error("[auth] Datastore unavailable while checking the session:", err instanceof Error ? err.message : err);
    return jsonError("Sign-in service is temporarily unavailable. Try again shortly.", 503);
  }
  return user ?? jsonError("Not signed in.", 401);
}

/** Null when `user` satisfies `opts`, else the 403. No option set = admin only (fail safe). */
async function authorize(user: SessionUser, opts: AccessOptions): Promise<NextResponse | null> {
  if (user.role === "admin") return null;
  if (opts.admin) return jsonError(FORBIDDEN, 403);
  if (opts.tabs !== undefined) {
    const wanted = Array.isArray(opts.tabs) ? opts.tabs : [opts.tabs];
    const allowed = await allowedTabs(user);
    return wanted.some((t) => allowed.includes(t)) ? null : jsonError(FORBIDDEN, 403);
  }
  if (opts.anyTab) return (await allowedTabs(user)).length > 0 ? null : jsonError(FORBIDDEN, 403);
  if (opts.anyUser) return null;
  return jsonError(FORBIDDEN, 403);
}

/** The signed-in user, or a ready-to-return 401 (503 if the datastore is down). */
export function requireUser(req?: NextRequest): Promise<SessionUser | NextResponse> {
  return resolveUser(req);
}

/** The user if entitled to ANY of `tabs` (admin always is), else 401 / 403. */
export async function requireTab(req: NextRequest | undefined, tabs: TabKey | TabKey[]): Promise<SessionUser | NextResponse> {
  const user = await resolveUser(req);
  if (user instanceof NextResponse) return user;
  return (await authorize(user, { tabs })) ?? user;
}

/** The user if admin, else 401 / 403. */
export async function requireAdmin(req?: NextRequest): Promise<SessionUser | NextResponse> {
  const user = await resolveUser(req);
  if (user instanceof NextResponse) return user;
  return (await authorize(user, { admin: true })) ?? user;
}

// --- withAuth -----------------------------------------------------------------------------------

export interface WithAuthOptions extends AccessOptions {
  /** Per-user fixed-window limit (never applied to the admin). 429 + Retry-After when exceeded. */
  rateLimit?: { bucket: string; limit: number; windowSec: number };
}

export type AuthedHandler<C = unknown> = (req: NextRequest, ctx: C, user: SessionUser) => Response | Promise<Response>;

/**
 * Wraps a route handler with: CSRF origin check (mutating methods) → live session → entitlement
 * (`admin` / `tabs` / `anyTab` / `anyUser`; none given = admin only) → optional per-user rate
 * limit → handler → `Cache-Control: private, no-store` on whatever comes back. Unexpected
 * exceptions become a generic 500 `{ error }`.
 *
 * `C` is the route's context type, passed through untouched: leave it out for static routes, and
 * give `{ params: Promise<{ id: string }> }` (params is a Promise in Next 16) for dynamic ones.
 */
export function withAuth<C = unknown>(
  handler: AuthedHandler<C>,
  opts: WithAuthOptions
): (req: NextRequest, ctx: C) => Promise<Response> {
  return async (req, ctx) => {
    try {
      const crossSite = checkOrigin(req);
      if (crossSite) return crossSite;

      const user = await resolveUser(req);
      if (user instanceof NextResponse) return user;

      const denied = await authorize(user, opts);
      if (denied) return denied;

      if (opts.rateLimit && user.role !== "admin") {
        const { bucket, limit, windowSec } = opts.rateLimit;
        let rl: RateLimitResult;
        try {
          rl = await rateLimit(bucket, user.id, limit, windowSec);
        } catch (err) {
          // The limiter protects the owner's API quotas, so a dead (or deliberately exhausted) KV
          // must not switch it off: count in this process instead. Per instance rather than
          // app-wide, but never unlimited.
          console.warn("[auth] Rate limiter unavailable, using the in-process limiter:", err instanceof Error ? err.message : err);
          rl = localRateLimit(bucket, user.id, limit, windowSec);
        }
        if (!rl.ok) {
          return jsonError("Too many requests. Please slow down and try again shortly.", 429, {
            "Retry-After": String(rl.retryAfterSec),
          });
        }
      }

      return noStore(await handler(req, ctx, user));
    } catch (err) {
      console.error(`[api] ${req.method} ${req.nextUrl.pathname} failed:`, err);
      return jsonError("Something went wrong. Please try again.", 500);
    }
  };
}

// --- session cookie helpers (auth routes) -------------------------------------------------------

/** Signed cookie value for a stored user. Throws SessionConfigError if no secret is configured. */
export function sessionTokenForUser(user: UserRecord): string {
  return signSession({ uid: user.id, role: user.role, email: user.email, v: user.sessionVersion });
}

/** Signed cookie value for the env admin, or null when admin login is disabled. */
export async function sessionTokenForAdmin(): Promise<string | null> {
  const version = adminSessionVersion(await getAdminSessionEpoch());
  if (version === null) return null;
  const admin = adminSessionUser();
  return signSession({ uid: admin.id, role: "admin", email: admin.email, v: version });
}

export function setSessionCookie(res: NextResponse, token: string): void {
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(), maxAge: 0 });
}
