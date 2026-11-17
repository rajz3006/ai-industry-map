import { NextResponse } from "next/server";
import { invalidateUserCache, jsonError, sessionTokenForUser, setSessionCookie, withAuth } from "@/lib/auth/guard";
import { validatePassword, verifyPassword } from "@/lib/auth/password";
import { PASSWORD_MAX_LENGTH } from "@/lib/auth/tabs";
import { getUserById, updateUser } from "@/lib/auth/users";

interface PasswordBody {
  current?: unknown;
  next?: unknown;
}

// Change own password. Bumping sessionVersion signs out every other device; this browser gets a
// fresh cookie in the same response so the user stays signed in here.
export const POST = withAuth(
  async (req, _ctx, sessionUser) => {
    if (sessionUser.role === "admin") {
      return jsonError("The admin password is set through the ADMIN_PASSWORD environment variable.", 400);
    }
    let body: PasswordBody;
    try {
      body = (await req.json()) as PasswordBody;
    } catch {
      return jsonError("Invalid JSON body", 400);
    }
    const { current, next } = body ?? {};
    if (typeof current !== "string" || !current) return jsonError("Current password is required.", 400);
    const problem = validatePassword(next);
    if (problem || typeof next !== "string") return jsonError(problem ?? "New password is required.", 400);

    // Read the record fresh (not the guard's cached copy) — this is a credential check.
    const user = await getUserById(sessionUser.id);
    if (!user) return jsonError("Not signed in.", 401);
    if (current.length > PASSWORD_MAX_LENGTH || !(await verifyPassword(current, user.passwordHash))) {
      return jsonError("Current password is incorrect.", 400);
    }

    const updated = await updateUser(user.id, { password: next });
    if (!updated) return jsonError("Not signed in.", 401);
    invalidateUserCache(user.id);
    const res = NextResponse.json({ ok: true });
    setSessionCookie(res, sessionTokenForUser(updated));
    return res;
  },
  // The limit is what stops a hijacked session from brute-forcing the current password.
  { anyUser: true, rateLimit: { bucket: "password", limit: 10, windowSec: 10 * 60 } }
);
