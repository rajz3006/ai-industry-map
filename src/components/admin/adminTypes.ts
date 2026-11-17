import type { AppConfig, PublicUser, RefreshOption, TabDef, UserStats } from "@/lib/auth/types";

/** GET /api/admin/users */
export interface UsersResponse {
  users: PublicUser[];
  stats: UserStats;
  persistent: boolean;
}

/** GET /api/admin/config */
export interface ConfigResponse {
  config: AppConfig;
  tabs: TabDef[];
  refreshOptionsMs: number[];
  refreshOptions: RefreshOption[];
  persistent: boolean;
}

/** What a section calls to report the result of a mutation in the shared live region. */
export type Notify = (kind: "ok" | "error", text: string) => void;

/**
 * Runs one admin API call. Resolves with the result, or null after reporting the failure
 * (a 401 additionally sends the browser to the re-auth login page).
 */
export type RunAction = <T>(
  call: () => Promise<T>,
  failurePrefix: string,
  /** Where to show the failure instead of the shared status line (e.g. inside an open dialog). */
  onError?: (message: string) => void
) => Promise<T | null>;

const DAY_MS = 86_400_000;

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "just now", "12 min ago", "3 h ago", "5 d ago", then a date. */
export function formatAgo(ms: number | null, now: number): string {
  if (ms === null) return "never";
  const diff = Math.max(0, now - ms);
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < DAY_MS) return `${Math.floor(diff / 3_600_000)} h ago`;
  if (diff < 30 * DAY_MS) return `${Math.floor(diff / DAY_MS)} d ago`;
  return formatDate(ms);
}
