import { NextRequest, NextResponse } from "next/server";
import { checkOrigin, clearSessionCookie, invalidateUserCache, noStore } from "@/lib/auth/guard";
import { ADMIN_UID, SESSION_COOKIE, verifySession } from "@/lib/auth/session";
import { adminSessionVersion, bumpAdminSessionEpoch, bumpSessionVersion, getAdminSessionEpoch } from "@/lib/auth/users";

// Public on purpose (see the proxy allow-list): clearing a cookie must work even when the session
// behind it is already invalid. The origin / content-type check stops other sites from signing a
// visitor out.
//
// Signing out also REVOKES the session server-side, so a copy of the cookie (shared computer,
// stolen cookie) stops working: a stored user's sessionVersion is bumped, the admin's session
// epoch is bumped. Either signs that account out on its other devices too. Revocation is
// best-effort — whatever happens, the browser's cookie is cleared and the answer is { ok: true }.
export async function POST(req: NextRequest) {
  const refused = checkOrigin(req);
  if (refused) return refused;

  const payload = verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (payload) {
    try {
      if (payload.uid === ADMIN_UID) {
        // Only a cookie that is valid right now may revoke: replaying an old one must not keep
        // signing the owner out.
        if (payload.v === adminSessionVersion(await getAdminSessionEpoch())) await bumpAdminSessionEpoch();
      } else {
        // bumpSessionVersion re-reads the record and only bumps when the cookie's version is current.
        await bumpSessionVersion(payload.uid, payload.v);
        invalidateUserCache(payload.uid);
      }
    } catch (err) {
      console.warn("[auth] Could not revoke the session on sign-out:", err instanceof Error ? err.message : err);
    }
  }

  const res = NextResponse.json({ ok: true });
  clearSessionCookie(res);
  return noStore(res);
}
