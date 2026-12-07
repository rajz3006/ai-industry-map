// Session gate for the whole app (replaces the old shared-password HTTP Basic Auth).
// Next.js 16 renamed `middleware.ts` to `proxy.ts` (same mechanism, new name/export; Node runtime).
//
// This runs on every request, including prefetches, so it does the cheap check only: "does the
// browser hold a validly signed, unexpired session cookie?" — no datastore access. Whether that
// user still exists / is active / may see a given tab is decided by the guards in
// src/lib/auth/guard.ts inside each route handler and page.
//
// Unlike the old gate this is enforced in development too; the dev defaults (admin / admin, fixed
// dev secret) keep `next dev` usable without any setup — on localhost only (step 2 below).
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isAdminOnlyPath, isPublicNextAsset, isTraversalPath } from "./lib/auth/paths.ts";
import { devDefaultsBlockRequest, SESSION_COOKIE, verifySession } from "./lib/auth/session.ts";
import { sanitizeNextPath } from "./lib/auth/tabs.ts";

// Reachable without a session. Exact paths — nothing else under /api/auth is public.
// /api/cron/durable is called by Vercel Cron (no cookie); the route itself checks the CRON_SECRET bearer.
const PUBLIC_PAGES = new Set(["/login", "/signup"]);
const PUBLIC_API = new Set(["/api/auth/login", "/api/auth/signup", "/api/auth/logout", "/api/cron/durable"]);

function stripTrailingSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

/** The request path exactly as it arrived (still percent-encoded), without query or fragment. */
function rawPathOf(request: NextRequest): string {
  const url = request.url;
  const start = url.indexOf("/", url.indexOf("://") + 3);
  if (start === -1) return "/";
  const end = url.slice(start).search(/[?#]/);
  return end === -1 ? url.slice(start) : url.slice(start, start + end);
}

function notFound(): NextResponse {
  return new NextResponse("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}

export function proxy(request: NextRequest): NextResponse {
  // 1. Path tricks first, before any allow-list is consulted: "/_next/..%2fx" used to match the
  //    "/_next/" pass-through below and was then served from /public by Next's static handler.
  //    Both spellings of the path are checked because either may be what a later layer decodes.
  if (isTraversalPath(rawPathOf(request)) || isTraversalPath(request.nextUrl.pathname)) return notFound();

  // 2. Dev defaults (admin / admin, fixed session secret) are for this machine only. Reached
  //    through a tunnel or LAN address they would hand the app to anyone with the URL.
  if (devDefaultsBlockRequest(request.headers)) {
    return new NextResponse(
      "Forbidden: this dev server is using the built-in development credentials, which only work on localhost. " +
        "Set ADMIN_PASSWORD and SESSION_SECRET (32+ characters) in .env.local to use it from another host.",
      { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } }
    );
  }

  const pathname = stripTrailingSlash(request.nextUrl.pathname);

  // 3. Build assets, the image optimizer and the dev HMR endpoint — and nothing else under
  //    /_next. (The matcher already skips clean /_next/static and /_next/image paths.)
  if (isPublicNextAsset(pathname) || pathname === "/favicon.ico") return NextResponse.next();
  if (pathname === "/_next" || pathname.startsWith("/_next/")) return notFound();

  const session = verifySession(request.cookies.get(SESSION_COOKIE)?.value);
  const signedIn = session !== null;

  // 4. Files in /public that only the admin may load. The proxy cannot read the datastore, but
  //    the admin account is env-defined and verifySession only accepts role "admin" on the admin
  //    uid, so the cookie's role is authoritative here. Everyone else gets a plain 404.
  if (isAdminOnlyPath(pathname)) {
    return session?.role === "admin" ? NextResponse.next() : notFound();
  }

  if (PUBLIC_API.has(pathname)) return NextResponse.next();

  if (PUBLIC_PAGES.has(pathname)) {
    if (!signedIn) return NextResponse.next();
    // A page found the (validly signed) cookie no longer maps to a live user and sent the
    // browser here with ?reauth=1: drop the stale cookie and show the form. Without this the
    // page and this redirect would bounce off each other forever.
    if (request.nextUrl.searchParams.get("reauth") === "1") {
      const res = NextResponse.next();
      res.cookies.delete(SESSION_COOKIE);
      return res;
    }
    return NextResponse.redirect(new URL("/", request.url));
  }

  if (signedIn) return NextResponse.next();

  // "/" is the public welcome page for visitors without a session; the page itself decides
  // between the landing page and the app (and bounces stale cookies to /login?reauth=1).
  if (pathname === "/") return NextResponse.next();

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: "Not signed in." },
      { status: 401, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  // 307 to the login page, remembering where the visitor was headed. `next` is this request's own
  // path + query, sanitized anyway (a request for "//host/…" has a path that is not a safe
  // redirect target); whoever consumes `next` must sanitize it again.
  const login = new URL("/login", request.url);
  const target = sanitizeNextPath(`${request.nextUrl.pathname}${request.nextUrl.search}`);
  if (target !== "/") login.searchParams.set("next", target);
  return NextResponse.redirect(login);
}

export const config = {
  // Everything runs through the proxy except CLEAN build-asset / image-optimizer paths and the
  // exact favicon. "Clean" matters: the exclusion used to be a bare prefix test, so
  // "/_next/static/..%2f..%2fx.html" and "/favicon.ico%2f..%2fx.html" skipped the proxy
  // entirely and were served from /public. A path with a ".." segment, "%" or a backslash in it is now
  // never excluded (it reaches the traversal check above), at the cost of the proxy also running
  // for the few asset URLs that legitimately contain a percent-escape.
  matcher: [
    "/((?!_next/static/(?!.*(?:/\\.\\.(?:/|$)|%|\\\\))|_next/image(?!.*(?:/\\.\\.(?:/|$)|%|\\\\))|favicon\\.ico$).*)",
  ],
};
