// Admin-editable app settings (role × tab matrix, shared price-refresh interval, sign-up mode),
// stored as one KV value. Reads are normalized on the way out, so whatever ends up in the store
// (hand edit, older version, bad write) can never brick the app or grant the Trade Desk.

import { getKv } from "../store/kv.ts";
import {
  DEFAULT_CONFIG,
  FAIL_CLOSED_CONFIG,
  GRANTABLE_TAB_KEYS,
  isValidMaxSignupsPerDay,
  MAX_SIGNUPS_PER_DAY_LIMIT,
  REFRESH_OPTIONS_MS,
  SIGNUP_MODES,
  STORED_ROLES,
  TAB_KEYS,
} from "./tabs.ts";
import type { AppConfig, SignupMode, StoredRole, TabKey } from "./types.ts";

const CONFIG_KEY = "config:app";
// Every guarded request needs the matrix; 10 s keeps that to one KV read per instance per window
// while an admin change still reaches other server instances almost immediately.
const CACHE_TTL_MS = 10_000;

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigValidationError";
  }
}

// On globalThis because `next dev` can load this module once per route bundle; a per-module cache
// would keep serving the old matrix to other routes after the admin saved a change.
interface ConfigCache {
  config: AppConfig | null;
  at: number;
}
const GLOBAL_KEY = "__aimapConfigCache";
function cache(): ConfigCache {
  const g = globalThis as unknown as Record<string, ConfigCache | undefined>;
  return (g[GLOBAL_KEY] ??= { config: null, at: 0 });
}

export function invalidateConfigCache(): void {
  const c = cache();
  c.config = null;
  c.at = 0;
}

function cloneConfig(c: AppConfig): AppConfig {
  return { ...c, tabMatrix: { member: [...c.tabMatrix.member], user: [...c.tabMatrix.user] } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Known grantable tabs only, de-duplicated, in TAB_DEFS order. */
function cleanTabs(list: unknown, fallback: TabKey[]): TabKey[] {
  if (!Array.isArray(list)) return [...fallback];
  const present = new Set<unknown>(list);
  return GRANTABLE_TAB_KEYS.filter((key) => present.has(key));
}

/**
 * Lenient: turns anything into a valid AppConfig. Unknown tab keys and `trading` are dropped, a
 * missing/invalid field falls back to its default.
 */
export function normalizeConfig(raw: unknown): AppConfig {
  const base = cloneConfig(DEFAULT_CONFIG);
  if (!isRecord(raw)) return base;
  const matrix = isRecord(raw.tabMatrix) ? raw.tabMatrix : {};
  return {
    tabMatrix: {
      member: cleanTabs(matrix.member, base.tabMatrix.member),
      user: cleanTabs(matrix.user, base.tabMatrix.user),
    },
    quoteRefreshMs:
      typeof raw.quoteRefreshMs === "number" && REFRESH_OPTIONS_MS.includes(raw.quoteRefreshMs)
        ? raw.quoteRefreshMs
        : base.quoteRefreshMs,
    signupMode:
      typeof raw.signupMode === "string" && (SIGNUP_MODES as readonly string[]).includes(raw.signupMode)
        ? (raw.signupMode as SignupMode)
        : base.signupMode,
    maxSignupsPerDay: isValidMaxSignupsPerDay(raw.maxSignupsPerDay) ? raw.maxSignupsPerDay : base.maxSignupsPerDay,
    updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : base.updatedAt,
    updatedBy: typeof raw.updatedBy === "string" ? raw.updatedBy.slice(0, 254) : base.updatedBy,
  };
}

/**
 * Current settings (a private copy — callers may mutate it). DEFAULT_CONFIG when the datastore
 * answered and nothing is stored yet. If the datastore is unreachable: the last config this
 * instance loaded; with none, FAIL_CLOSED_CONFIG (no tabs for member/user, sign-ups closed) —
 * an outage must not hand every signed-in user the default tabs the admin may have revoked, or
 * reopen sign-ups the admin closed. The admin is unaffected (admin always has every tab).
 */
export async function getConfig(): Promise<AppConfig> {
  const c = cache();
  const now = Date.now();
  if (c.config && now - c.at < CACHE_TTL_MS) return cloneConfig(c.config);
  try {
    const config = normalizeConfig(await getKv().get<unknown>(CONFIG_KEY));
    c.config = config;
    c.at = now;
    return cloneConfig(config);
  } catch (err) {
    console.error("[auth] Could not load app config from the datastore:", err instanceof Error ? err.message : err);
    return cloneConfig(c.config ?? FAIL_CLOSED_CONFIG);
  }
}

/** Strict counterpart of cleanTabs for admin input: unknown keys are an error, `trading` is stripped. */
function validateTabs(role: StoredRole, list: unknown): TabKey[] {
  if (!Array.isArray(list)) throw new ConfigValidationError(`tabMatrix.${role} must be an array of tab keys.`);
  const unknown = list.filter((key) => typeof key !== "string" || !(TAB_KEYS as readonly string[]).includes(key));
  if (unknown.length > 0) {
    throw new ConfigValidationError(
      `Unknown tab key in tabMatrix.${role}: ${unknown.map((k) => JSON.stringify(k)).join(", ").slice(0, 200)}`
    );
  }
  return cleanTabs(list, []);
}

/**
 * Validates and applies a partial update (any subset of tabMatrix / tabMatrix.member /
 * tabMatrix.user / quoteRefreshMs / signupMode / maxSignupsPerDay; `updatedAt` / `updatedBy` in the input are
 * ignored so the UI can PUT back what it GOT). Throws ConfigValidationError with a message fit
 * to show the admin; storage failures propagate as-is.
 */
export async function updateConfig(patch: unknown, updatedBy: string): Promise<AppConfig> {
  if (!isRecord(patch)) throw new ConfigValidationError("Request body must be a JSON object.");
  const allowed = ["tabMatrix", "quoteRefreshMs", "signupMode", "maxSignupsPerDay", "updatedAt", "updatedBy"];
  const extra = Object.keys(patch).filter((k) => !allowed.includes(k));
  if (extra.length > 0) throw new ConfigValidationError(`Unknown setting: ${extra.join(", ").slice(0, 200)}`);

  const kv = getKv();
  // Start from what is stored, not from the cache: another instance may have saved since.
  const next = normalizeConfig(await kv.get<unknown>(CONFIG_KEY));

  if (patch.tabMatrix !== undefined) {
    if (!isRecord(patch.tabMatrix)) throw new ConfigValidationError("tabMatrix must be an object keyed by role.");
    const roles = Object.keys(patch.tabMatrix);
    const badRole = roles.filter((r) => !(STORED_ROLES as readonly string[]).includes(r));
    if (badRole.length > 0) {
      throw new ConfigValidationError(
        `tabMatrix only accepts the roles "member" and "user" (got ${badRole.join(", ").slice(0, 100)}). Admin always has every tab.`
      );
    }
    for (const role of STORED_ROLES) {
      if (patch.tabMatrix[role] !== undefined) next.tabMatrix[role] = validateTabs(role, patch.tabMatrix[role]);
    }
  }
  if (patch.quoteRefreshMs !== undefined) {
    if (typeof patch.quoteRefreshMs !== "number" || !REFRESH_OPTIONS_MS.includes(patch.quoteRefreshMs)) {
      throw new ConfigValidationError(`quoteRefreshMs must be one of ${REFRESH_OPTIONS_MS.join(", ")}.`);
    }
    next.quoteRefreshMs = patch.quoteRefreshMs;
  }
  if (patch.signupMode !== undefined) {
    if (typeof patch.signupMode !== "string" || !(SIGNUP_MODES as readonly string[]).includes(patch.signupMode)) {
      throw new ConfigValidationError(`signupMode must be one of ${SIGNUP_MODES.join(", ")}.`);
    }
    next.signupMode = patch.signupMode as SignupMode;
  }
  if (patch.maxSignupsPerDay !== undefined) {
    if (!isValidMaxSignupsPerDay(patch.maxSignupsPerDay)) {
      throw new ConfigValidationError(`maxSignupsPerDay must be a whole number from 0 to ${MAX_SIGNUPS_PER_DAY_LIMIT} (0 = no new sign-ups).`);
    }
    next.maxSignupsPerDay = patch.maxSignupsPerDay;
  }

  next.updatedAt = Date.now();
  next.updatedBy = updatedBy;
  await kv.set(CONFIG_KEY, next);
  invalidateConfigCache();
  return cloneConfig(next);
}
