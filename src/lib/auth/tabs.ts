// Tab (permission key) definitions, the default role × tab matrix and the allowed price-refresh
// intervals. Pure data + pure helpers with no Node built-ins: imported by client components
// (admin matrix editor, tab bar), by server code, and by unit tests.

import type { AppConfig, RefreshOption, Role, SignupMode, StoredRole, TabDef, TabKey, UserStatus } from "./types.ts";

export const TAB_DEFS: readonly TabDef[] = [
  {
    key: "network",
    label: "The Map",
    description: "Interactive network map of AI-industry companies and the money/supply links between them.",
    grantable: true,
    defaults: { user: true, member: true },
  },
  {
    key: "overview",
    label: "AI Overview",
    description: "Narrative overview: the industry's circular financing loops and the key risks.",
    grantable: true,
    defaults: { user: true, member: true },
  },
  {
    key: "markets",
    label: "Markets",
    description: "Live price table for every mapped ticker, grouped by category.",
    grantable: true,
    defaults: { user: true, member: true },
  },
  {
    key: "movers",
    label: "Daily movers",
    description: "Today's biggest gainers and losers across the map, with trend and news context.",
    grantable: true,
    defaults: { user: true, member: true },
  },
  {
    key: "calendar",
    label: "Earnings calendar",
    description: "Upcoming earnings dates for mapped companies, with the per-ticker earnings playbook.",
    grantable: true,
    defaults: { user: true, member: true },
  },
  {
    key: "opportunities",
    label: "Opportunities",
    description: "Dip list: mapped stocks trading well below recent highs, with suggested entry ranges.",
    grantable: true,
    defaults: { user: false, member: true },
  },
  {
    key: "catalyst",
    label: "Catalyst Radar",
    description: "Forward-looking signals: theme/peer moves, near-term earnings, SEC insider-buy and 8-K filings.",
    grantable: true,
    defaults: { user: false, member: true },
  },
  {
    key: "sweep",
    label: "Sweep Setups",
    description: "Daily scan for the sweep strategy: which stocks have a setup ready, with each stock's backtest.",
    grantable: true,
    defaults: { user: false, member: true },
  },
  {
    key: "closing",
    label: "Stock Picker",
    description: "End-of-day stock picker with entry, target and stop levels.",
    grantable: true,
    defaults: { user: false, member: false },
  },
  {
    key: "evaluator",
    label: "Evaluator",
    description: "Step-by-step fundamental evaluation of one ticker (spends FMP / Alpha Vantage API quota).",
    grantable: true,
    defaults: { user: false, member: false },
  },
  {
    key: "backtest",
    label: "Fast Rotation",
    description: "Backtest of the daily top-losers fast-rotation strategy.",
    grantable: true,
    defaults: { user: false, member: false },
  },
  {
    key: "trading",
    label: "Trade Desk",
    description: "The owner's Alpaca paper-trading desk: account, positions and order entry. Admin only.",
    grantable: false,
    defaults: { user: false, member: false },
  },
];

export const TAB_KEYS: readonly TabKey[] = TAB_DEFS.map((t) => t.key);
/** Tabs the admin may grant in the matrix (everything except `trading`). */
export const GRANTABLE_TAB_KEYS: readonly TabKey[] = TAB_DEFS.filter((t) => t.grantable).map((t) => t.key);

export const STORED_ROLES: readonly StoredRole[] = ["member", "user"];
export const USER_STATUSES: readonly UserStatus[] = ["active", "pending", "disabled"];
export const SIGNUP_MODES: readonly SignupMode[] = ["open", "approval", "closed"];

const MINUTE = 60_000;
export const REFRESH_OPTIONS: readonly RefreshOption[] = [
  { ms: 1 * MINUTE, label: "1 min" },
  { ms: 5 * MINUTE, label: "5 min" },
  { ms: 15 * MINUTE, label: "15 min" },
  { ms: 30 * MINUTE, label: "30 min" },
  { ms: 60 * MINUTE, label: "60 min" },
];
export const REFRESH_OPTIONS_MS: readonly number[] = REFRESH_OPTIONS.map((o) => o.ms);
export const DEFAULT_REFRESH_MS = 5 * MINUTE;

/** "5 min" for a known option; a best-effort label otherwise. */
export function refreshLabel(ms: number): string {
  return REFRESH_OPTIONS.find((o) => o.ms === ms)?.label ?? `${Math.round(ms / MINUTE)} min`;
}

/** Global new-accounts-per-UTC-day cap: default and the range the admin may set. */
export const DEFAULT_MAX_SIGNUPS_PER_DAY = 50;
export const MAX_SIGNUPS_PER_DAY_LIMIT = 10_000;

export function isValidMaxSignupsPerDay(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_SIGNUPS_PER_DAY_LIMIT;
}

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;
export const NAME_MAX_LENGTH = 80;

function defaultTabsFor(role: StoredRole): TabKey[] {
  return TAB_DEFS.filter((t) => t.grantable && t.defaults[role]).map((t) => t.key);
}

export const DEFAULT_CONFIG: AppConfig = {
  tabMatrix: { member: defaultTabsFor("member"), user: defaultTabsFor("user") },
  quoteRefreshMs: DEFAULT_REFRESH_MS,
  signupMode: "open",
  maxSignupsPerDay: DEFAULT_MAX_SIGNUPS_PER_DAY,
  updatedAt: 0,
  updatedBy: "default",
};

/**
 * What non-admin code gets when the settings cannot be read at all (datastore unreachable and
 * nothing loaded earlier): nobody but the admin sees a tab, and nobody can sign up. The open
 * defaults above are only right when the datastore answered "nothing stored yet".
 */
export const FAIL_CLOSED_CONFIG: AppConfig = {
  tabMatrix: { member: [], user: [] },
  quoteRefreshMs: DEFAULT_REFRESH_MS,
  signupMode: "closed",
  maxSignupsPerDay: 0,
  updatedAt: 0,
  updatedBy: "unavailable",
};

export function isTabKey(value: unknown): value is TabKey {
  return typeof value === "string" && (TAB_KEYS as readonly string[]).includes(value);
}

/**
 * Tabs a role is entitled to under `config`, in TAB_DEFS order. Admin always gets every tab;
 * other roles get their matrix row minus anything unknown or non-grantable (so `trading` can
 * never leak to a non-admin even if a bad config were stored).
 */
export function tabsForRole(role: Role, config: Pick<AppConfig, "tabMatrix">): TabKey[] {
  if (role === "admin") return [...TAB_KEYS];
  const granted = new Set<string>(config.tabMatrix[role] ?? []);
  return GRANTABLE_TAB_KEYS.filter((key) => granted.has(key));
}

/**
 * Reduces a user-supplied `next` redirect target to a same-site path. Anything that is not a
 * plain absolute path ("/x") — including protocol-relative "//host" and the "/\host" variant
 * some browsers treat the same way — falls back to "/".
 */
export function sanitizeNextPath(next: string | null | undefined): string {
  if (typeof next !== "string" || next.length === 0 || next.length > 2048) return "/";
  if (next[0] !== "/" || next[1] === "/" || next[1] === "\\") return "/";
  // Control characters and backslashes have no business in a path we redirect to.
  if (/[\u0000-\u001f\u007f\\]/.test(next)) return "/";
  return next;
}
