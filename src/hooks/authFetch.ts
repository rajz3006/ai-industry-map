"use client";

import { sanitizeNextPath } from "@/lib/auth/tabs";

// One place that reacts to "the server no longer accepts this session" for every fetch in the app.
//
// The app has ~40 fetch call sites (hooks, components, fetchInChunks), each with its own error
// handling. Rather than editing every one, this module wraps window.fetch once on the client and
// inspects the status of same-origin /api responses on the way through:
//   401 → the session is gone (expired, user disabled, signed out elsewhere): one full navigation
//         to the re-auth login page, no matter how many requests were in flight.
//   403 → the user's entitlements changed under the open page: notify subscribers (SessionProvider
//         re-fetches the session so the tab bar corrects itself). The response is handed back
//         untouched, so each caller's existing `{error}` handling still shows its message.
// Responses are never consumed or altered here.

/**
 * Mirror of REAUTH_LOGIN_PATH in src/lib/auth/session.ts. That module imports node:crypto, so it
 * cannot be pulled into the browser bundle; keep the two in sync. `reauth=1` makes the proxy drop
 * the stale cookie instead of bouncing the "signed-in" browser straight back to `/`.
 */
export const REAUTH_LOGIN_PATH = "/login?reauth=1";

// A 401 from these is an answer to the form that was just submitted (bad credentials), not a sign
// that an existing session died.
const NO_REDIRECT_PATHS = new Set(["/api/auth/login", "/api/auth/signup", "/api/auth/logout"]);

declare global {
  interface Window {
    /** The browser's own fetch, kept so a hot-reload re-wraps the original instead of stacking wrappers. */
    __aimapNativeFetch?: typeof fetch;
  }
}

type Listener = () => void;
const forbiddenListeners = new Set<Listener>();
let redirecting = false;

/** Subscribe to "an /api call was refused with 403". Returns the unsubscribe function. */
export function onForbidden(listener: Listener): () => void {
  forbiddenListeners.add(listener);
  return () => forbiddenListeners.delete(listener);
}

/** Full navigation to the re-auth login page, remembering the current path. Fires at most once per page. */
export function redirectToLogin(): void {
  if (redirecting || typeof window === "undefined") return;
  const { pathname, search } = window.location;
  if (pathname === "/login" || pathname === "/signup") return;
  redirecting = true;
  const next = sanitizeNextPath(`${pathname}${search}`);
  window.location.assign(next === "/" ? REAUTH_LOGIN_PATH : `${REAUTH_LOGIN_PATH}&next=${encodeURIComponent(next)}`);
}

/** Pathname of a same-origin /api request, or null for anything else. */
function sameOriginApiPath(input: RequestInfo | URL): string | null {
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, window.location.href);
    if (url.origin !== window.location.origin) return null;
    return url.pathname === "/api" || url.pathname.startsWith("/api/") ? url.pathname : null;
  } catch {
    return null;
  }
}

function install(): void {
  const native = window.__aimapNativeFetch ?? window.fetch.bind(window);
  window.__aimapNativeFetch = native;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const res = await native(input, init);
    if (res.status === 401 || res.status === 403) {
      const path = sameOriginApiPath(input);
      if (path) {
        if (res.status === 401) {
          if (!NO_REDIRECT_PATHS.has(path)) redirectToLogin();
        } else if (!path.startsWith("/api/auth/")) {
          forbiddenListeners.forEach((l) => l());
        }
      }
    }
    return res;
  };

  // A page restored from the back/forward cache keeps this module's state; allow a fresh redirect.
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) redirecting = false;
  });
}

// Installed at module evaluation (not in an effect): child components' effects run before their
// parents', so an effect in SessionProvider would be too late for the first quote/earnings fetch.
if (typeof window !== "undefined") install();
