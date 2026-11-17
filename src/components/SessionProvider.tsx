"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { SessionInfo, TabKey } from "@/lib/auth/types";
import { isTabKey } from "@/lib/auth/tabs";
// Importing this module is what installs the app-wide 401/403 handling (see authFetch.ts).
import { onForbidden } from "@/hooks/authFetch";

// The signed-in user, the tabs they may open and the admin-set price-refresh interval.
//
// The first value comes from the server (src/app/page.tsx reads the cookie and passes
// SessionInfo down), so the server-rendered HTML and the first client render agree on the tab
// list and the initial view. After that it is kept current: the admin can edit the role × tab
// matrix or the refresh interval while this page is open, and the server enforces the change
// within seconds — so the session is re-read every few minutes, when the window becomes visible
// or regains focus, and right after any API call is refused with 403.

const POLL_MS = 3 * 60_000;
/** Focus / visibility changes can fire in bursts; never re-read more often than this. */
const FOCUS_MIN_GAP_MS = 30_000;
/** A screenful of hooks can all be refused at once; one re-read covers them. */
const FORBIDDEN_MIN_GAP_MS = 5_000;

const SessionContext = createContext<SessionInfo | null>(null);

function parseSessionInfo(value: unknown): SessionInfo | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<SessionInfo>;
  const u = v.user;
  if (!u || typeof u.id !== "string" || typeof u.email !== "string" || typeof u.name !== "string") return null;
  if (u.role !== "admin" && u.role !== "member" && u.role !== "user") return null;
  if (!Array.isArray(v.tabs) || typeof v.quoteRefreshMs !== "number") return null;
  return {
    user: { id: u.id, email: u.email, name: u.name, role: u.role },
    tabs: v.tabs.filter(isTabKey),
    quoteRefreshMs: v.quoteRefreshMs,
  };
}

function sameSession(a: SessionInfo, b: SessionInfo): boolean {
  return (
    a.quoteRefreshMs === b.quoteRefreshMs &&
    a.user.id === b.user.id &&
    a.user.email === b.user.email &&
    a.user.name === b.user.name &&
    a.user.role === b.user.role &&
    a.tabs.length === b.tabs.length &&
    a.tabs.every((t, i) => t === b.tabs[i])
  );
}

export function SessionProvider({ initial, children }: { initial: SessionInfo; children: ReactNode }) {
  const [info, setInfo] = useState<SessionInfo>(initial);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let lastAt = Date.now(); // the server-provided value is fresh at mount

    async function refresh(minGapMs: number) {
      if (inFlight || document.visibilityState === "hidden") return;
      if (Date.now() - lastAt < minGapMs) return;
      inFlight = true;
      lastAt = Date.now();
      try {
        // A 401 here is handled by the fetch wrapper (redirect to the login page).
        const res = await fetch("/api/auth/session", { cache: "no-store" });
        if (!res.ok) return;
        const next = parseSessionInfo(await res.json());
        // Keep the previous object when nothing changed so consumers do not re-render.
        if (next && !cancelled) setInfo((prev) => (sameSession(prev, next) ? prev : next));
      } catch {
        // Offline or a transient server error: keep what we have and try again on the next tick.
      } finally {
        inFlight = false;
      }
    }

    const interval = setInterval(() => refresh(0), POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh(FOCUS_MIN_GAP_MS);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const offForbidden = onForbidden(() => refresh(FORBIDDEN_MIN_GAP_MS));

    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      offForbidden();
    };
  }, []);

  return <SessionContext.Provider value={info}>{children}</SessionContext.Provider>;
}

/** The current session. Must be rendered under <SessionProvider> (src/app/page.tsx). */
export function useSession(): SessionInfo {
  const info = useContext(SessionContext);
  if (!info) throw new Error("useSession must be used inside <SessionProvider>");
  return info;
}

/** True when the signed-in user is entitled to ANY of the given tabs. */
export function useHasTab(...keys: TabKey[]): boolean {
  const { tabs } = useSession();
  return keys.some((k) => tabs.includes(k));
}

export function useIsAdmin(): boolean {
  return useSession().user.role === "admin";
}
