"use client";

import { useSession } from "@/components/SessionProvider";

/**
 * The app-wide live-price refresh interval, in milliseconds. It is set by the admin (prices come
 * from the owner's rate-limited API keys, served to everyone from one shared server snapshot) and
 * reaches the browser as part of the session — users cannot change it. The value updates in place
 * when the admin changes the setting, because SessionProvider re-reads the session periodically.
 */
export function usePollingInterval(): number {
  return useSession().quoteRefreshMs;
}
