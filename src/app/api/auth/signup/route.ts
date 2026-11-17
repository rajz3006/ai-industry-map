import { NextRequest, NextResponse } from "next/server";
import { readJsonBody } from "@/lib/auth/body";
import { clientAddress } from "@/lib/auth/clientAddress";
import { getConfig } from "@/lib/auth/config";
import { checkOrigin, jsonError, noStore, sessionTokenForUser, setSessionCookie } from "@/lib/auth/guard";
import { validatePassword } from "@/lib/auth/password";
import { rateLimit } from "@/lib/auth/rateLimit";
import { isProduction } from "@/lib/auth/session";
import { NAME_MAX_LENGTH } from "@/lib/auth/tabs";
import { cleanName, createUser, isValidEmail, toSessionUser, UserError } from "@/lib/auth/users";
import { getKv } from "@/lib/store/kv";

interface SignupBody {
  email?: unknown;
  name?: unknown;
  password?: unknown;
}

// Per client address (see src/lib/auth/clientAddress.ts). 10, not 5: households, offices and
// mobile carriers put many people behind one address.
const IP_LIMIT = 10;
const WINDOW_SEC = 60 * 60;
// The global cap (config.maxSignupsPerDay) is one KV counter per UTC day: a window of exactly
// 86 400 s makes the limiter's window index the UTC day number.
const DAY_SEC = 24 * 60 * 60;

export async function POST(req: NextRequest) {
  const refused = checkOrigin(req);
  if (refused) return refused;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return jsonError(parsed.error, parsed.status);
  const { email, name, password } = (parsed.body ?? {}) as SignupBody;

  try {
    const kv = getKv();
    // Deployed without a KV, accounts would live in one server instance's memory and vanish on
    // the next cold start — refuse rather than hand out logins that silently stop working.
    if (!kv.isPersistent() && isProduction()) {
      return jsonError(
        "Sign-up is unavailable: the app has no persistent datastore configured yet. Ask the admin to connect one.",
        503
      );
    }

    const config = await getConfig();
    if (config.signupMode === "closed") return jsonError("Sign-ups are currently closed.", 403);

    // Cheap shape checks before the limiter so typos do not burn the hourly allowance.
    if (!isValidEmail(email)) return jsonError("Enter a valid email address.", 400);
    const cleanedName = cleanName(name);
    if (!cleanedName) return jsonError(`Name must be 1–${NAME_MAX_LENGTH} characters.`, 400);
    const passwordProblem = validatePassword(password);
    if (passwordProblem || typeof password !== "string") return jsonError(passwordProblem ?? "Password is required.", 400);

    const rl = await rateLimit("signup-ip", clientAddress(req.headers), IP_LIMIT, WINDOW_SEC);
    if (!rl.ok) {
      return jsonError("Too many sign-ups from this network. Please try again later.", 429, {
        "Retry-After": String(rl.retryAfterSec),
      });
    }

    // Global cap on new accounts per UTC day, whatever addresses they come from: the per-address
    // limit alone does not stop someone with many addresses from filling the datastore. Counted
    // before the account is created (strict cap; an attempt that then fails still used a slot).
    if (config.maxSignupsPerDay <= 0) {
      return jsonError("New sign-ups are paused for today. Please try again tomorrow.", 429);
    }
    const daily = await rateLimit("signup-day", "app", config.maxSignupsPerDay, DAY_SEC);
    if (!daily.ok) {
      return jsonError("Today's limit for new accounts has been reached. Please try again tomorrow.", 429, {
        "Retry-After": String(daily.retryAfterSec),
      });
    }

    const status = config.signupMode === "approval" ? "pending" : "active";
    const user = await createUser({ email, name: cleanedName, password, status });

    if (status === "pending") {
      return noStore(NextResponse.json({ status: "pending" }, { status: 201 }));
    }
    const res = NextResponse.json({ status: "active", user: toSessionUser(user) }, { status: 201 });
    setSessionCookie(res, sessionTokenForUser(user));
    return noStore(res);
  } catch (err) {
    if (err instanceof UserError) {
      return jsonError(err.message, err.code === "exists" ? 409 : 400);
    }
    console.error("[auth] Sign-up failed:", err instanceof Error ? err.message : err);
    return jsonError("Sign-up is temporarily unavailable. Please try again shortly.", 503);
  }
}
