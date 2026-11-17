import { NextRequest, NextResponse } from "next/server";
import { readJsonBody } from "@/lib/auth/body";
import { clientAddress } from "@/lib/auth/clientAddress";
import {
  checkOrigin,
  invalidateUserCache,
  jsonError,
  noStore,
  sessionTokenForAdmin,
  sessionTokenForUser,
  setSessionCookie,
} from "@/lib/auth/guard";
import {
  isLoginBlocked,
  LOGIN_ADDRESS_LIMIT,
  LOGIN_WINDOW_SEC,
  recordLoginFailure,
  type LoginThrottleOptions,
} from "@/lib/auth/loginThrottle";
import { dummyVerify, verifyPassword } from "@/lib/auth/password";
import { localRateLimit, rateLimit, type RateLimitResult } from "@/lib/auth/rateLimit";
import { PASSWORD_MAX_LENGTH } from "@/lib/auth/tabs";
import {
  adminSessionUser,
  EMAIL_MAX_LENGTH,
  getUserByEmail,
  isAdminLoginId,
  normalizeEmail,
  recordLogin,
  toSessionUser,
  verifyAdminLogin,
} from "@/lib/auth/users";

interface LoginBody {
  email?: unknown;
  password?: unknown;
}

// Deliberately identical for "no such account" and "wrong password".
const BAD_CREDENTIALS = "Incorrect email or password.";

function tooMany(retryAfterSec: number): NextResponse {
  return jsonError("Too many sign-in attempts. Please wait a few minutes and try again.", 429, {
    "Retry-After": String(retryAfterSec),
  });
}

export async function POST(req: NextRequest) {
  const refused = checkOrigin(req);
  if (refused) return refused;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return jsonError(parsed.error, parsed.status);
  const { email, password } = (parsed.body ?? {}) as LoginBody;
  if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
    return jsonError("Email and password are required.", 400);
  }
  // Over-long ids cannot belong to an account; cut them so they cannot bloat keys or hashing.
  const loginId = normalizeEmail(email).slice(0, EMAIL_MAX_LENGTH);
  const isAdmin = isAdminLoginId(loginId);
  const address = clientAddress(req.headers);

  try {
    // --- per-address limit (every attempt) ------------------------------------------------------
    // The admin account lives in the environment so the owner can get in even when the datastore
    // is down. Its throttling therefore falls back to in-process counters instead of failing the
    // login; for everyone else a dead datastore means no login is possible anyway.
    let local = false;
    let addressLimit: RateLimitResult;
    try {
      addressLimit = await rateLimit("login-ip", address, LOGIN_ADDRESS_LIMIT, LOGIN_WINDOW_SEC);
    } catch (err) {
      if (!isAdmin) throw err;
      console.warn("[auth] Rate limiter unavailable on admin login, using in-process limiter:", err instanceof Error ? err.message : err);
      local = true;
      addressLimit = localRateLimit("login-ip", address, LOGIN_ADDRESS_LIMIT, LOGIN_WINDOW_SEC);
    }
    if (!addressLimit.ok) return tooMany(addressLimit.retryAfterSec);

    // --- failure lock (see src/lib/auth/loginThrottle.ts) ---------------------------------------
    // Looked up, not counted: only a FAILED verification below moves these counters. The lock is
    // per account + address; the admin has no account-wide backstop at all, so nobody at another
    // address can lock the owner out.
    const throttle: LoginThrottleOptions = { accountBackstop: !isAdmin, local };
    let block;
    try {
      block = await isLoginBlocked(loginId, address, throttle);
    } catch (err) {
      if (!isAdmin) throw err;
      throttle.local = true;
      block = await isLoginBlocked(loginId, address, throttle);
    }
    if (block.blocked) return tooMany(block.retryAfterSec);

    const fail = async (): Promise<NextResponse> => {
      try {
        await recordLoginFailure(loginId, address, throttle);
      } catch (err) {
        if (!isAdmin) throw err;
        await recordLoginFailure(loginId, address, { ...throttle, local: true });
      }
      return jsonError(BAD_CREDENTIALS, 401);
    };

    // --- admin (env account) --------------------------------------------------------------------
    if (isAdmin) {
      const token = verifyAdminLogin(loginId, password) ? await sessionTokenForAdmin() : null;
      if (!token) {
        // Spend the same scrypt time as a stored-user check, so the response time of a wrong
        // password does not reveal which login id is the admin's.
        await dummyVerify(password.slice(0, PASSWORD_MAX_LENGTH));
        return fail();
      }
      const res = NextResponse.json({ user: adminSessionUser() });
      setSessionCookie(res, token);
      return noStore(res);
    }

    // --- stored users ---------------------------------------------------------------------------
    const user = password.length <= PASSWORD_MAX_LENGTH ? await getUserByEmail(loginId) : null;
    if (!user) {
      // Spend the same scrypt time as a real check so timing does not reveal account existence.
      await dummyVerify(password.slice(0, PASSWORD_MAX_LENGTH));
      return fail();
    }
    if (!(await verifyPassword(password, user.passwordHash))) return fail();

    // Only someone who proved they own the account learns its status.
    if (user.status === "pending") {
      return jsonError("Your account is waiting for approval by the admin. You will be able to sign in once it is approved.", 403);
    }
    if (user.status !== "active") {
      return jsonError("This account has been disabled. Contact the admin if you think this is a mistake.", 403);
    }

    const updated = (await recordLogin(user.id)) ?? user;
    invalidateUserCache(user.id);
    const res = NextResponse.json({ user: toSessionUser(updated) });
    setSessionCookie(res, sessionTokenForUser(updated));
    return noStore(res);
  } catch (err) {
    console.error("[auth] Login failed:", err instanceof Error ? err.message : err);
    return jsonError("Sign-in is temporarily unavailable. Please try again shortly.", 503);
  }
}
