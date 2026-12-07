// Shared auth types. Type-only file with no imports, so it is safe to import from client
// components as well as server code and plain-node unit tests.

export type Role = "admin" | "member" | "user";
export type UserStatus = "active" | "pending" | "disabled";
export type TabKey =
  | "network"
  | "overview"
  | "markets"
  | "movers"
  | "calendar"
  | "opportunities"
  | "catalyst"
  | "sweep"
  | "closing"
  | "evaluator"
  | "backtest"
  | "trading";
export type SignupMode = "open" | "approval" | "closed";
/** Roles that exist as stored accounts and as rows in the tab matrix (admin is env-defined). */
export type StoredRole = Exclude<Role, "admin">;

/** Stored in the KV. Never sent to clients as-is — use PublicUser. */
export interface UserRecord {
  id: string;
  /** Lower-cased, unique. */
  email: string;
  name: string;
  passwordHash: string;
  role: StoredRole;
  status: UserStatus;
  /** Epoch milliseconds. */
  createdAt: number;
  lastLoginAt: number | null;
  lastSeenAt: number | null;
  loginCount: number;
  /** Bumped to invalidate every session cookie already issued to this user. */
  sessionVersion: number;
}
export type PublicUser = Omit<UserRecord, "passwordHash" | "sessionVersion">;

/** What the guards return and what /api/auth/session sends. */
export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export interface AppConfig {
  tabMatrix: Record<StoredRole, TabKey[]>;
  /** One of REFRESH_OPTIONS_MS. */
  quoteRefreshMs: number;
  signupMode: SignupMode;
  /** Global cap on accounts created per UTC day (0 = no new sign-ups today). Integer 0–10000. */
  maxSignupsPerDay: number;
  updatedAt: number;
  updatedBy: string;
}

/** GET /api/auth/session */
export interface SessionInfo {
  user: SessionUser;
  tabs: TabKey[];
  quoteRefreshMs: number;
}

/** GET /api/admin/users → stats */
export interface UserStats {
  total: number;
  active: number;
  pending: number;
  disabled: number;
  /** lastSeenAt within the last 7 days. */
  active7d: number;
  /** createdAt within the last 7 days. */
  signups7d: number;
}

/** One row of TAB_DEFS (see tabs.ts). */
export interface TabDef {
  key: TabKey;
  label: string;
  /** What the tab shows — for the admin matrix editor. */
  description: string;
  /** False = admin only, can never be granted through the matrix. */
  grantable: boolean;
  /** Whether a fresh install grants this tab to each stored role. */
  defaults: Record<StoredRole, boolean>;
}

export interface RefreshOption {
  ms: number;
  label: string;
}
