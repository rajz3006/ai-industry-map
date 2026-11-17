# RBAC + multi-user sign-in — design contract

Status tracker: [RBAC_STATUS.md](../RBAC_STATUS.md). This file is the contract every
implementation agent codes against. If you must deviate, update this file and say so in
your final report.

## Goal

Make the app safe to share by link. Every visitor signs up and gets their own login. Each
login only sees the tabs its role is entitled to, and that is enforced on the server (API
routes), not only by hiding buttons. The owner is the admin and configures, from the UI:

- which role sees which tab (the role × tab matrix),
- each user's role / status,
- whether sign-ups are open,
- the one shared price-refresh interval (users cannot change it).

Prices are fetched from the owner's API keys once per interval for the whole app and the
cached result is served to every user, so user count does not multiply upstream API calls.

## Decisions (fixed)

| Topic | Decision |
|---|---|
| Identity | Email + password. Unique account per email (lower-cased). No phone, no OAuth, no email verification (no mail provider available). |
| Password hashing | `crypto.scrypt` (N=16384, r=8, p=1, 16-byte salt, 64-byte key), stored as `scrypt$N$r$p$saltB64$hashB64`. Min length 8, max 200. |
| Session | Stateless signed cookie `aimap_session`: `base64url(JSON payload) + "." + base64url(HMAC-SHA256)`. Payload `{ uid, role, email, iat, exp, v }`. 30-day expiry. `httpOnly`, `sameSite=lax`, `path=/`, `secure` in production. |
| Session secret | `SESSION_SECRET` env, at least 32 characters; **required in production** (missing or short → fail closed: nothing signs or verifies). Never derived from `ADMIN_PASSWORD`. In dev with none set → fixed dev-only secret + console warning, honoured for localhost requests only. See "Phase 3 hardening". |
| Roles | `admin`, `member`, `user`. New sign-ups are `user`. `member` is a trusted tier the admin can promote people to. `admin` always has every tab and is not editable in the matrix. |
| Admin account | Defined by env, never stored: login id `ADMIN_EMAIL` (or legacy `ADMIN_USERNAME`, default `admin`) + `ADMIN_PASSWORD`. uid `admin`. Always works even if the datastore is down. In dev with no `ADMIN_PASSWORD`: `admin` / `admin` + console warning (localhost requests only). In production with no `ADMIN_PASSWORD`: admin login disabled. Sign-up with the admin's email/username is rejected. |
| User status | `active`, `pending`, `disabled`. Only `active` can sign in / hold a session. |
| Sign-up mode | `open` (active immediately), `approval` (created `pending` until the admin approves), `closed`. Default `open`. |
| Datastore | Small KV abstraction. Production: Upstash Redis REST via `fetch` (env `KV_REST_API_URL`+`KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL`+`UPSTASH_REDIS_REST_TOKEN`). Local dev: JSON file under `.cache/appdata/` (git-ignored). On Vercel with no KV env: memory-only backend, `isPersistent() === false`, sign-up refuses with a clear 503 — admin env login and default config still work. **No new npm dependencies.** |
| Enforcement | `src/proxy.ts` only checks "has a validly signed, unexpired session cookie" (no datastore access). Every API route handler additionally calls a guard that loads the live user (role/status may have changed) and checks the tab entitlement. |
| HTTP caching | Every guarded API response carries `Cache-Control: private, no-store`. No `s-maxage` anywhere under `/api` (a CDN hit would skip the entitlement check). Sharing happens in the server-side cache instead. |
| CSRF | `sameSite=lax` cookie + every mutating request (`POST/PUT/PATCH/DELETE`) must carry `Content-Type: application/json` (415 otherwise) + reject those whose `Origin` header is present and its host differs from the request `Host`. |
| Trading | Tab `trading` and every `/api/trading/*` + `/api/desk` route are admin-only and cannot be granted in the matrix. Order buttons elsewhere (Stock Picker) are hidden for non-admins. |

## Tabs (permission keys)

`TabKey` — one key per top-level tab:

| key | label | views in IndustryMap | default `user` | default `member` | grantable |
|---|---|---|---|---|---|
| `network` | The Map | `network` | ✔ | ✔ | yes |
| `overview` | AI Overview | `loops`, `risks` | ✔ | ✔ | yes |
| `markets` | Markets | `markets` | ✔ | ✔ | yes |
| `movers` | Daily movers | `movers` | ✔ | ✔ | yes |
| `calendar` | Earnings calendar | `calendar` | ✔ | ✔ | yes |
| `opportunities` | Opportunities | `opportunities` | – | ✔ | yes |
| `catalyst` | Catalyst Radar | `catalyst` | – | ✔ | yes |
| `closing` | Stock Picker | `closing` | – | – | yes |
| `evaluator` | Evaluator | `evaluator` | – | – | yes |
| `backtest` | Fast Rotation | `backtest` | – | – | yes |
| `trading` | Trade Desk | `trading` | – | – | **no (admin only)** |

A user with zero entitled tabs sees a friendly "nothing has been shared with you yet" page.

## Module layout and public interfaces

Library code under `src/lib/auth/` and `src/lib/store/` must use **relative imports only**
(no `@/` alias) and no `next/*` imports except in the files marked (next), so it is unit
testable with plain `node --test` (Node 26 strips TS types natively).

```
src/lib/store/kv.ts            KV interface + getKv() backend selection
src/lib/store/fileKv.ts        dev JSON-file backend
src/lib/store/upstashKv.ts     Upstash REST backend
src/lib/store/memoryKv.ts      in-memory backend (tests, non-persistent fallback)
src/lib/auth/types.ts          shared types (below) — safe to import from client components
src/lib/auth/tabs.ts           TAB_DEFS, TAB_KEYS, defaults — safe for client
src/lib/auth/password.ts       hashPassword, verifyPassword
src/lib/auth/session.ts        signSession, verifySession, cookie name/options (no next imports)
src/lib/auth/users.ts          user CRUD on KV + admin env account
src/lib/auth/config.ts         AppConfig get/update on KV (+ short in-memory cache)
src/lib/auth/rateLimit.ts      KV-backed fixed-window limiter
src/lib/auth/guard.ts   (next) getSessionUser(), requireUser(), requireTab(), requireAdmin(), withAuth()
src/lib/sharedCache.ts         KV-backed shared cache with in-memory L1 + in-flight dedupe
src/lib/quoteSnapshot.ts       app-wide quote snapshot on top of sharedCache (no next imports)
```

### `src/lib/auth/types.ts`

```ts
export type Role = "admin" | "member" | "user";
export type UserStatus = "active" | "pending" | "disabled";
export type TabKey = "network" | "overview" | "markets" | "movers" | "calendar"
  | "opportunities" | "catalyst" | "closing" | "evaluator" | "backtest" | "trading";
export type SignupMode = "open" | "approval" | "closed";

export interface UserRecord {          // stored, never sent to clients as-is
  id: string; email: string; name: string;
  passwordHash: string; role: Exclude<Role, "admin">; status: UserStatus;
  createdAt: number; lastLoginAt: number | null; lastSeenAt: number | null; loginCount: number;
  sessionVersion: number;              // bump to invalidate that user's sessions
}
export type PublicUser = Omit<UserRecord, "passwordHash" | "sessionVersion">;

export interface SessionUser {         // what guards return and /api/auth/session sends
  id: string; email: string; name: string; role: Role;
}
export interface AppConfig {
  tabMatrix: Record<"member" | "user", TabKey[]>;
  quoteRefreshMs: number;              // one of REFRESH_OPTIONS_MS
  signupMode: SignupMode;
  maxSignupsPerDay: number;            // integer 0–10000, default 50; 0 = no new sign-ups
  updatedAt: number; updatedBy: string;
}
export interface SessionInfo {         // GET /api/auth/session
  user: SessionUser; tabs: TabKey[]; quoteRefreshMs: number;
}
```

`REFRESH_OPTIONS_MS` = 1, 5, 15, 30, 60 minutes; default 5 minutes. (No "off", no sub-minute.)

### KV interface (`src/lib/store/kv.ts`)

```ts
export interface Kv {
  get<T>(key: string): Promise<T | null>;                       // JSON-decoded
  set(key: string, value: unknown, opts?: { exSeconds?: number; nx?: boolean }): Promise<boolean>; // false if nx and exists
  del(...keys: string[]): Promise<void>;
  mget<T>(keys: string[]): Promise<(T | null)[]>;
  sadd(key: string, ...members: string[]): Promise<void>;
  srem(key: string, ...members: string[]): Promise<void>;
  smembers(key: string): Promise<string[]>;
  incr(key: string, exSecondsOnCreate?: number): Promise<number>; // atomic counter with TTL set on first incr
  isPersistent(): boolean;
}
export function getKv(): Kv;
```

Keys: `user:{id}`, `user-email:{email}` → id (written with `nx` to make sign-up race-safe),
`users` (set of ids), `config:app`, `cache:{name}`, `rl:{bucket}:{id}:{window}`.

### Guards (`src/lib/auth/guard.ts`)

```ts
getSessionUser(req?: NextRequest): Promise<SessionUser | null>   // cookie → verify → live user check
requireUser(req): Promise<SessionUser | NextResponse>            // 401 JSON {error} if none
requireTab(req, tabs: TabKey | TabKey[]): Promise<SessionUser | NextResponse>  // 403 if not entitled to ANY of tabs
requireAdmin(req): Promise<SessionUser | NextResponse>
allowedTabs(user: SessionUser): Promise<TabKey[]>
// Wrapper used by every existing route — also adds Cache-Control: private, no-store,
// the CSRF origin check on mutating methods, and optional per-user rate limiting:
withAuth(handler, opts: { tabs?: TabKey | TabKey[]; admin?: boolean; anyUser?: boolean; anyTab?: boolean;
                          rateLimit?: { bucket: string; limit: number; windowSec: number } })
```

Live user check: stored users are re-read from KV (in-memory cache ≤ 30 s) so a role change,
disable, or `sessionVersion` bump takes effect within 30 s without re-login. `lastSeenAt` is
updated at most once per 5 minutes per user. Rate limits never apply to the admin. If the
datastore cannot be reached, a cached record may be used for at most 5 more minutes, then 503.

## HTTP API

All JSON. Errors are `{ "error": string }` with a proper status.

| Route | Access | Purpose |
|---|---|---|
| `POST /api/auth/signup` `{email,name,password}` | public, IP rate-limited | create account; sets cookie if active; `{status:"pending"}` if approval mode |
| `POST /api/auth/login` `{email,password}` | public, IP + account rate-limited | sets cookie. Same generic error for unknown email / bad password. |
| `POST /api/auth/logout` | any | clears cookie and revokes the session server-side (all of that account's devices) |
| `GET /api/auth/session` | signed in | `SessionInfo` |
| `POST /api/auth/password` `{current,next}` | signed in (not admin) | change own password, bumps `sessionVersion`, re-issues cookie |
| `GET /api/admin/users` | admin | `{ users: PublicUser[], stats: { total, active, pending, disabled, active7d, signups7d }, persistent: boolean }` |
| `PATCH /api/admin/users/[id]` `{role?,status?,name?,resetPassword?}` | admin | update; a status or password change bumps `sessionVersion` (signs the user out); a role change applies live |
| `DELETE /api/admin/users/[id]` | admin | delete account |
| `GET /api/admin/config` | admin | `{ config: AppConfig, tabs: TAB_DEFS, refreshOptionsMs, persistent }` |
| `PUT /api/admin/config` partial `AppConfig` | admin | validated update (unknown tab keys rejected, `trading` stripped) |

## Pages

| Path | Access | Notes |
|---|---|---|
| `/login`, `/signup` | public (signed-in users are redirected to `/`) | match the app's existing visual language (globals.css tokens, light + dark theme) |
| `/` | signed in | server component reads the session and passes `SessionInfo` into `IndustryMap` |
| `/admin` | admin (others → `/`) | Users table + stats, role × tab matrix, refresh interval, sign-up mode |

Proxy public allow-list: `/login`, `/signup`, `/api/auth/login`, `/api/auth/signup`,
`/api/auth/logout`, `/_next/static/*`, `/_next/image`, `/_next/webpack-hmr`, `favicon.ico`
(any other `/_next/*` path → 404; see "Phase 3 hardening" for the path rules). Everything else without a valid
session: pages → 307 to `/login?next=…`; `/api/*` → 401 JSON. HTTP Basic Auth is removed.

## Existing API routes → required entitlement

Access is granted if the user holds ANY listed tab (admin always passes; rate limits are per
user and never apply to the admin). Verified against the real component → route usage in
phase 2B; see "Phase 2B as implemented" for what changed from the first draft and why.

| Route | Access | Per-user rate limit | Called by |
|---|---|---|---|
| `GET /api/quote` | any signed-in user | 120 / min | `IndustryMap` (toolbar/app-wide poll), `AlertsPanel`, `Dossier`, `MarketsTable`, `StockDetail` |
| `GET /api/earnings` | any signed-in user | 60 / min | `IndustryMap` (app-wide, passed to most tabs) |
| `GET /api/profile` | any tab (≥ 1) | 120 / min | `StockDetail` drawer (opens from every tab) |
| `GET /api/candles` | any tab (≥ 1) | 120 / min | `StockDetail`, `TradeChart` |
| `GET /api/news` | any tab (≥ 1) | 120 / min | `NodeNews` (drawer + map dossier), `OpportunitiesScreener`, `SignalsPanel`, `TradeDesk` |
| `GET /api/earnings-research` | any tab (≥ 1) | 60 / hour (Alpha Vantage 25/day, shared) | `EarningsResearch` inside the `StockDetail` drawer |
| `GET /api/movers` | `movers`, `catalyst` | 60 / min | `MoversTable`, `CatalystRadar` |
| `GET /api/movers/trend`, `/api/movers/news`, `/api/movers/signals` | `movers` | 60 / min each | `MoversTable`, `MoversNewsPanel`, `SignalsPanel` |
| `GET /api/opportunities` | `opportunities` | 60 / min | `OpportunitiesScreener` (+ admin-only `TradeDesk`) |
| `GET /api/entry-range` | `markets` | 60 / min | `MarketsTable` (polls every 15 s while filling) |
| `GET /api/closing` | `closing` | 30 / 5 min | `ClosingBell` |
| `GET /api/evaluate` | `evaluator` | 60 / hour (FMP 250/day, shared) | `StockEvaluator` |
| `GET /api/filings` | `catalyst` | 30 / 5 min | `CatalystRadar` |
| `GET /api/backtest/fast-rotation` | `backtest` | 30 / 5 min | `FastRotationBacktest` |
| `GET /api/trading/account`, `GET /api/trading/positions`, `POST`/`DELETE /api/trading/order`, `GET /api/desk` | admin only | – | `TradeDesk`, `ClosingBell` order button, `public/day-trade-desk.html` |
| `POST /api/admin/refresh-quotes` | admin only | – | admin console "Refresh now" → `{ ok: true }` |

## Shared price refresh

- `/api/quote` is answered by filtering an app-wide snapshot of the whole tracked US universe
  (`allUSSymbols`) held in `sharedCache` with TTL = `config.quoteRefreshMs` (minus 2 s slack).
  All users and all server instances read the same snapshot; a burst of users triggers one
  upstream fetch (in-flight dedupe + KV `nx` lock). Details in "Phase 2B as implemented".
- The response carries the snapshot time in the `X-Quotes-As-Of` header (epoch ms) so the UI's
  "Prices updated …" is truthful.
- The client polls at `quoteRefreshMs` from `SessionInfo`; the toolbar's refresh dropdown is
  removed for everyone and replaced by a read-only "Refresh: 5 min" label. Admin changes it
  in `/admin`.
- Admin gets a "Refresh now" action (`POST /api/admin/refresh-quotes`) that invalidates the
  snapshot so the next request refetches.

## Environment variables (new)

```
SESSION_SECRET=      # REQUIRED in production: 32+ random characters (openssl rand -base64 48)
ADMIN_EMAIL=         # admin login id (falls back to ADMIN_USERNAME, default "admin")
KV_REST_API_URL=     # Upstash Redis REST (Vercel Marketplace injects these)
KV_REST_API_TOKEN=
AIMAP_DATA_DIR=      # optional, local only: directory of the JSON-file store (default .cache/appdata)
```

## Phase 1 as implemented (additions and deviations — this section wins over the sketches above)

Import paths: route handlers / components use `@/lib/auth/<file>` and `@/lib/store/kv`. Inside
`src/lib/auth` and `src/lib/store` (and from `tests/`) imports are relative **with the `.ts`
extension** and type imports use `import type` — required by Node's type stripping; verified with
`node --test`, `tsc --noEmit` and the Next dev bundler.

**types.ts** — as specified, plus `StoredRole = Exclude<Role, "admin">`, `UserStats`, `TabDef`
(`{ key, label, description, grantable, defaults: { member: boolean; user: boolean } }`) and
`RefreshOption` (`{ ms, label }`).

**tabs.ts** (client-safe) — `TAB_DEFS`, `TAB_KEYS`, `GRANTABLE_TAB_KEYS`, `STORED_ROLES`,
`USER_STATUSES`, `SIGNUP_MODES`, `REFRESH_OPTIONS` (with labels), `REFRESH_OPTIONS_MS`,
`DEFAULT_REFRESH_MS`, `refreshLabel(ms)`, `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`,
`NAME_MAX_LENGTH`, `DEFAULT_CONFIG`, `isTabKey(v)`, `tabsForRole(role, config)`,
`sanitizeNextPath(next)` (the one function every consumer of `?next=` must use).

**kv.ts** — `Kv` as specified; also `KvSetOptions`, `upstashEnv()`, `setKvForTests(kv | null)`,
re-export of `UpstashError`. `incr` on Upstash is `MULTI [SET key 0 EX ttl NX, INCR key]`.

**session.ts** — `SESSION_COOKIE`, `SESSION_MAX_AGE_SEC`, `ADMIN_UID`, `REAUTH_LOGIN_PATH`,
`SessionPayload`, `SessionConfigError`, `isProduction()`, `warnOnce()`, `getSessionSecret()`,
`signSession({ uid, role, email, v }, nowMs?)`, `verifySession(token, nowMs?)` (null on any
failure, never throws), `sessionCookieOptions()`. `iat`/`exp` are epoch **seconds**. `v` is always
a number: the user's `sessionVersion`, or for the admin 48 bits of
`HMAC(session secret, ADMIN_PASSWORD [+ admin session epoch])`.

**guard.ts** — the listed functions plus:
- `withAuth<C = unknown>(handler: (req, ctx: C, user) => Response | Promise<Response>, opts)`.
  `opts` gains **`anyTab: true`** = "signed in with at least one tab" (the stock-drawer routes).
  Precedence: `admin` > `tabs` > `anyTab` > `anyUser`; **no option at all = admin only**.
- `requireUser(req?)`, `requireAdmin(req?)`, `requireTab(req | undefined, tabs)` — `req` is
  optional (falls back to `cookies()`), and they return 503 when the datastore is unreachable.
- `getSessionInfo(req?)` → `SessionInfo | null` for server components.
- `checkOrigin(req)`, `jsonError(message, status, headers?)`, `noStore(res)`,
  `invalidateUserCache(id?)`, `sessionTokenForUser(user)`, `sessionTokenForAdmin()`,
  `setSessionCookie(res, token)`, `clearSessionCookie(res)`.
- `getSessionUser()` throws only if the datastore is down and there is no cached copy of the
  user younger than 30 s + 5 min.

**Stale cookies and the proxy.** The proxy trusts any validly signed cookie, so a disabled /
deleted / re-versioned user still passes it. A page that gets `null` from `getSessionUser()` /
`getSessionInfo()` must `redirect(REAUTH_LOGIN_PATH)` (`/login?reauth=1`): the proxy then deletes
the cookie and shows the login form instead of bouncing the "signed-in" browser back to `/`
(which would loop). Client code that gets a 401 from an API should navigate to the same path.

**Session invalidation.** `sessionVersion` is bumped on a status or password change, which signs
that user out everywhere. A role change does NOT bump it: the guard resolves the role from the
live record, so promotions/demotions (like matrix changes) apply within ~30 s without re-login.

**HTTP API details.**
- `POST /api/auth/signup` → 201 `{ status: "active", user: SessionUser }` + cookie, or 201
  `{ status: "pending" }`. Errors: 400 validation, 403 closed, 409 exists (also for the admin's
  id), 429 (10/hour per client address, or the global `maxSignupsPerDay` cap reached), 413 body
  over 10 kB, 415 not JSON, 503 no persistent store in production / datastore down.
- `POST /api/auth/login` → 200 `{ user: SessionUser }` + cookie. 401 generic, 403 pending /
  disabled (only after the password verified), 429 — see "Login throttling" under "Phase 3
  hardening" (the original "8 / 10 min per account, counted before verification" rule is gone).
  The admin id falls back to in-process counters when the datastore is down.
- `POST /api/auth/logout` → `{ ok: true }`; also bumps the account's `sessionVersion` / the admin
  session epoch. `POST /api/auth/password` → `{ ok: true }` + new
  cookie; 400 for the admin; 10 / 10 min per user.
- `PATCH /api/admin/users/[id]` → `{ user: PublicUser }`; `DELETE` → `{ ok: true }`; 404 unknown
  id; 400 for id `admin`.
- `GET /api/admin/config` also returns `refreshOptions` (`{ ms, label }[]`). `PUT` → `{ config }`;
  400 with a descriptive message on invalid input (unknown keys, unknown tabs, bad values).

**Proxy.** Auth is enforced in development too (dev defaults: admin / admin, fixed dev secret —
localhost only). The original "every `/_next/*` path passes" rule was a bypass and is replaced by
the path rules in "Phase 3 hardening".

## Phase 2B as implemented (API enforcement + shared refresh — wins over the sketches above)

**Enforcement.** Every route under `src/app/api` exports `withAuth(...)` handlers with the access
and rate limit in the route table above. No route sets its own `Cache-Control` any more (all
`s-maxage` headers were deleted; `withAuth` stamps `private, no-store`). `/api/desk` lost its
wildcard CORS headers and `OPTIONS` handler, so `public/day-trade-desk.html` only works when
served by the app to a signed-in admin, no longer from `file://`.

**Route table corrections (first draft → reality).**
- `/api/entry-range`: was `opportunities`/`closing`/`evaluator`; its only caller is
  `MarketsTable` → now `markets` (a markets-only user would otherwise lose both entry-range columns).
- `/api/earnings-research`: was `calendar`/`catalyst`; it is fetched by `EarningsResearch` inside
  the `StockDetail` drawer, which opens from every tab → now "any tab" with an hourly limit.
- `/api/movers`: was `movers`/`opportunities`/`catalyst`; callers are `MoversTable` and
  `CatalystRadar` only → `movers`, `catalyst`.
- `/api/movers/trend`, `/news`, `/signals`: same draft row; only the Daily movers tab renders
  them → `movers`.
- Unchanged after verification: quote, earnings, profile, candles, news, opportunities, closing,
  evaluate, filings, backtest, trading/*, desk. (`StockEvaluator` mentions movers/filings/
  opportunities only in a comment; it calls `/api/evaluate` alone.)

**`src/lib/sharedCache.ts`** — `getOrLoad<T>(key, ttlMs, loader, opts?) → { value, asOf }`,
`invalidate(keyOrPrefix)`, `sharedCache` (the app-wide instance), `createSharedCache(opts)` /
`SharedCache` (injectable `kv`, `now`, `sleep`, `state` for tests).
- Layers: L1 on `globalThis` → KV `cache:{key}@{gen}` (written with TTL) → loader. `asOf` is the
  epoch ms the value was loaded from upstream and travels with the value through the KV.
- Freshness is judged at read time against the `ttlMs` passed on that call, so a shortened admin
  interval applies to already-cached values immediately.
- De-dupe: one in-flight load per key per process; across instances a KV `nx` lock
  (`cache-lock:{key}@{gen}`, 30 s auto-expiry). A loser polls the KV every 250 ms for the winner's
  value, takes over the lock if the winner failed, and after 8 s loads for itself — never hangs.
- A loader that throws caches nothing (callers of that load get the error; the next call retries).
  Partial results are the caller's decision: the value is cached as returned, and
  `opts.ttlMsFor(value)` can shorten its life (0 = do not cache).
- KV errors: degrade to L1 + loader, one `console.warn` per process, KV skipped for 30 s.
  Values over 512 kB of JSON stay in L1. `opts.kv: false` = L1 + in-flight de-dupe only.
- `invalidate("quotes")` covers `quotes` and every `quotes:…` key: it increments
  `cache-gen:{prefix}` in the KV; the summed generations of a key's prefixes are part of its
  L1/KV key. The calling instance switches at once, others when they re-read the counters
  (every 30 s at most). Cost on the hot path: an L1 hit makes no KV call except that re-read.

**Quote snapshot (`src/lib/quoteSnapshot.ts`, wired in `src/lib/serverQuotes.ts`).**
- The universe is cached in chunks `quotes:u:{i}:{fingerprint}`; each chunk is loaded by one
  batched `fetchQuoteMap` call. With Alpaca credentials the whole universe is one chunk = one
  upstream request per interval for the whole app; Finnhub-only deployments use chunks of 40
  (one rate-limited call per symbol) so each chunk completes and caches independently.
- Requests are answered by filtering; the JSON body shape is unchanged (one entry per requested
  symbol, request order, max 100 symbols).
- Symbols outside the universe (**admin only** since phase 3 — for other roles the route answers
  `{ error }` for them without calling the snapshot service): must match `^[A-Z0-9][A-Z0-9.\-]{0,11}$` (else
  `{ error: "Invalid symbol" }`, no upstream call), at most 5 per request, each cached as
  `quotes:x:{SYM}` for the interval (errors ≤ 60 s), and new upstream lookups are limited to
  30 per minute app-wide (KV counter `rl:quote-extra:app:*`); over a cap → `{ error }` entry.
- A universe chunk in which more than half the symbols errored is kept 15 s instead of the
  interval, so an outage neither poisons a whole interval nor causes a retry per request.
- `fetchQuoteMap` no longer has its own 10 s per-symbol cache (it would make `asOf` untruthful).
- TTL = `quoteRefreshMs − 2 s`, read from `getConfig()` on every request (config cache ≤ 10 s),
  so an interval change needs no redeploy.

**Other routes on `sharedCache`.**
- `/api/candles` → `candles:{symbol}:{range}` (KV, existing per-range TTLs; "no bars" remembered
  60 s, an upstream failure 30 s; symbol must be in the tracked universe → 400).
- `/api/movers/news` → `moversNews:{sessionDate}` (KV, 20 min).
- `/api/earnings-research` → `earnings-research:v2:{symbol}` (KV, 24 h; 1 h when a source failed).
- `loadBarSet()` / `loadLongBarSet()` in `src/lib/moversData.ts` (behind movers, movers/trend,
  movers/signals, movers/news, opportunities, closing, entry-range) → `bars:movers` / `bars:long`
  with `kv: false`: gains in-flight de-dupe, stays per-process because a bar set is megabytes of JSON (estimated, not measured).
- Deliberately left on their existing in-process caches: `/api/evaluate` (own cache + in-flight
  map, 45 min), `/api/closing` per-symbol evaluation cache (10 min), `/api/entry-range`
  fundamentals (24 h, synchronous cache API in `evaluation/entryRange.ts`), `/api/opportunities`
  price targets (18 h), `/api/earnings`, `/api/profile`, `/api/news`, `/api/filings`,
  `/api/backtest/fast-rotation`, `evaluation/evalBars.ts`. Their upstream cost is bounded per
  server instance and TTL, not per user, but is repeated on every cold instance.

**Tests.** `tests/sharedCache.test.ts` (23 tests): TTL, L1 vs KV, in-flight and cross-instance
de-dupe, bounded wait, failure handling, KV outage, invalidation, and the quote invariant
("200 requests from 2 instances inside one interval → 1 upstream call").

## Phase 3 hardening (security review fixes — wins over everything above)

The app is meant to be shared publicly with open sign-up, backed by the owner's free-tier API
keys. An independent review produced 11 findings; this section is the resulting contract.

**1. Upstream error text never reaches a client.** `src/lib/safeError.ts` →
`publicErrorMessage(err, fallback)`: an error's message is forwarded only if it is one of this
app's own provider errors (`AlpacaError`, `FinnhubError`, `FmpError`, `AlphaVantageError`,
`SecError` — fixed text + status + our own path/symbol) and contains no URL, query string or
credential-like word; anything else (fetch failures, JSON parse errors, upstream bodies) becomes
the route's fixed fallback. Every route and lib that used to return `err.message` uses it. Alpha
Vantage's `Note` / `Information` text (which quotes the API key) is replaced by a fixed message,
and the research cache key moved to `earnings-research:v2:` so previously cached notices are never
served. One deliberate exception: `/api/trading/order` (admin only) still shows Alpaca's own
rejection text.

**2. Symbol allow-list.** `src/lib/servedSymbols.ts` is the single answer to "is this a symbol the
app serves?": exactly `allUSSymbols`, the US-listed tickers on the map. Every list the UI can open
the stock drawer from (Daily movers, Opportunities, Stock Picker, Catalyst Radar, Evaluator,
Markets, the map dossier) is built server-side from that same table — none is a market-wide
screener — so no "recently emitted symbols" set is needed. A route that starts emitting symbols
from outside the map must extend the helper, or its rows will 400 in the drawer.
- `/api/profile`, `/api/news`, `/api/candles`, `/api/earnings-research`, `/api/earnings?symbol=`:
  unknown symbol → 400 `{ error }` before any upstream call.
- `/api/earnings?symbols=`: at most 20 per request (the UI sends 8) else 400; unknown symbols get
  an `{ error }` entry. `/api/filings?symbols=`: at most 20 else 400; unknown symbols are listed in
  `unavailable`. `/api/quote`: symbols outside the universe are answered `{ error }` for
  non-admins. `/api/evaluate` already restricted itself to the universe.
- Bounded memory: the provider cache in `src/lib/finnhub.ts` (`cacheGet`/`cacheSet`, shared by
  all provider clients) holds at most 3 000 entries (expired first, then oldest; periodic sweep);
  its rate-limit queue holds at most 200 sleeping callers, further ones fail at once with a
  429-style `FinnhubError`; `sharedCache` prunes its invalidation-counter map (`maxGens`, 4 000).

**3. Sign-up throttling.**
- `config.maxSignupsPerDay` (default 50, integer 0–10000, 0 = paused): global cap on new accounts
  per UTC day, one KV counter `rl:signup-day:app:{utcDay}`, counted before the account is created
  (an attempt that then fails still uses a slot). Reached → 429. Editable in the admin console
  (Sign-ups section) and via `PUT /api/admin/config`.
- Per client address: 10 / hour (was 5).
- Client address (`src/lib/auth/clientAddress.ts`, used by sign-up and login): on Vercel
  (`VERCEL` set) `x-real-ip`, else the first `x-forwarded-for` entry (the platform overwrites
  both). Anywhere else the LAST `x-forwarded-for` entry — the one the nearest reverse proxy
  appended; a client-supplied first hop is ignored — or the constant `unknown` when absent.
  Assumption off Vercel: exactly one reverse proxy that appends to/sets `X-Forwarded-For`; with no
  proxy at all the header is client-supplied and only the shared `unknown` bucket is reliable.
  IPv6 addresses are collapsed to their /64; IPv4-mapped IPv6 to the IPv4; non-addresses to
  `unknown`.

**4. Session secret.** See the decisions table: `SESSION_SECRET` ≥ 32 characters, mandatory in
production, no derivation from `ADMIN_PASSWORD` (every user holds a cookie + MAC, which would
allow offline guessing of the admin password). The admin cookie's `v` still mixes
`ADMIN_PASSWORD` with the session secret, so changing the admin password signs the admin out.
Existing deployments that only set `ADMIN_PASSWORD` must add `SESSION_SECRET` before deploying.

**5. Login throttling** (`src/lib/auth/loginThrottle.ts`). Three fixed-window counters:
every attempt per client address 20 / 10 min; FAILED attempts per account + address 8 / 10 min;
FAILED attempts per account from anywhere 100 / hour (stored users only). The route looks the
failure counters up first (no count), verifies, and counts only a failed verification — a correct
password never moves a counter. So someone guessing from elsewhere no longer locks the account's
owner out; only the guesser's own address is locked, and the account-wide block needs 100 failures
in an hour. The admin has no account-wide counter at all. A wrong password on the admin id runs
the same dummy scrypt as an unknown email (response time no longer reveals the admin login id).
The error for unknown email / wrong password is unchanged and identical.

**6. Proxy path rules** (`src/lib/auth/paths.ts`, `src/proxy.ts`), in order:
1. A path containing a `..` segment, a backslash, or an encoded slash / backslash / dot / percent
   (`%2f %5c %2e %25`, any case) → 404. Checked on the raw URL and on `nextUrl.pathname`.
2. Dev defaults in effect and Host not loopback → 403 (finding 9).
3. `/_next/static/*`, `/_next/image`, `/_next/webpack-hmr`, `/favicon.ico` pass; any other
   `/_next/*` → 404.
4. Admin-only public files (`ADMIN_ONLY_PATHS`: `/day-trade-desk.html`, matched after decoding,
   lower-casing and slash cleanup) → served only when the verified cookie's role is `admin`
   (authoritative: the admin account is env-defined), 404 for everyone else including anonymous.

The `matcher` no longer excludes `_next/static`, `_next/image` or `favicon.ico` by bare prefix
(`/_next/static/..%2f..%2fx.html` and `/favicon.ico%2f..%2fx.html` skipped the proxy entirely):
only clean paths — no `..` segment, `%` or backslash — are excluded.

**7. Datastore failure fails closed.** `withAuth`'s per-user rate limit falls back to the
in-process limiter when the KV errors (was: allow). A cached user record may stand in for at most
5 minutes past its 30 s life during an outage, then requests get 503. `getConfig()` with the
datastore unreachable and nothing loaded earlier returns `FAIL_CLOSED_CONFIG` (no tabs for
member/user, sign-ups closed, cap 0); "reachable, nothing stored" still returns `DEFAULT_CONFIG`.
KV commands per request were left as they are (user ≤ 1 read / 30 s, config ≤ 1 / 10 s, one
counter increment per rate-limited request); the allow-list removes the per-junk-symbol
cache/lock/counter traffic.

**8. Sign-out revokes.** `POST /api/auth/logout` with a currently valid cookie bumps the stored
user's `sessionVersion` (`bumpSessionVersion`, only if the cookie's version is current), or for the
admin increments the KV counter `admin:session-epoch`, which is folded into the admin cookie's
`v` (epoch 0 = the original derivation). A copied cookie therefore dies — and so do that
account's sessions on other devices (accepted). Other server instances notice within their 30 s
caches. The owner is never locked out: if the epoch cannot be read the last known value is used,
else 0. Accepted consequences: during a datastore outage on a cold instance the admin must sign in
again, and an admin cookie revoked at an earlier epoch can be accepted until the datastore is back.
The proxy only checks the signature, so a revoked admin cookie can still fetch the static
`/day-trade-desk.html` shell (its API calls are refused).

**9. Dev defaults are localhost-only.** Outside production, when `SESSION_SECRET` or
`ADMIN_PASSWORD` is unset (fixed dev secret / `admin`-`admin` in effect), the proxy answers 403
with an explanation unless `Host` — and `X-Forwarded-Host`, if present — is `localhost`,
`127.0.0.1` or `[::1]` (any port). Production is unaffected (it fails closed instead).

**10. Input hygiene.** Emails: printable ASCII only, ≤ 254 characters. Names: NFC-normalised,
Unicode control (Cc) and format (Cf: zero-width, bidi) characters stripped before trimming and the
1–80 length check. The public auth routes read their body through `readJsonBody` (10 kB cap:
`Content-Length` over the cap → 413, and the stream is counted while read so a missing or false
length is caught too). `checkOrigin` — called by `withAuth` and the three public auth routes —
requires `Content-Type: application/json` on every mutating request, body or not (415); client
code must send it on bodiless `POST`/`DELETE` calls as well.

**11. Security headers** (`next.config.ts`, all routes): `X-Frame-Options: DENY`,
`Content-Security-Policy: frame-ancestors 'none'` (that directive only — the inline theme script
rules out a full CSP for now), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`.

**New modules.** `src/lib/safeError.ts`, `src/lib/servedSymbols.ts`, `src/lib/bounded.ts`,
`src/lib/auth/clientAddress.ts`, `src/lib/auth/loginThrottle.ts`, `src/lib/auth/body.ts`,
`src/lib/auth/paths.ts`. `rateLimit.ts` lost `clientIp` and gained `rateLimitPeek` /
`localRateLimitPeek` / `windowRetryAfterSec`; `sessionTokenForAdmin()` is now async.
New KV keys: `admin:session-epoch`, `rl:signup-day:…`, `rl:login-fail:…`, `rl:login-fail-acct:…`.

**Tests.** `tests/hardening.test.ts` plus additions to the session, config, users and rate-limit
suites (157 tests in total).

## Ground rules for implementation agents

- Read `AGENTS.md`: this is Next.js 16 with breaking changes. Read the relevant guide under
  `node_modules/next/dist/docs/` before using a Next API (`proxy.md`, `cookies.md`,
  `route.md`, `authentication.md`). `cookies()` is async. `middleware.ts` is now `proxy.ts`.
  Dynamic route handler `params` is a Promise.
- No new npm dependencies.
- Only touch the files your brief assigns you. Other agents are editing the same tree.
- Do not run `next build`, do not start/stop a dev server on port 3000 (the owner's is
  running), do not commit, do not deploy, do not read or print `.env.local` values.
  Verify with `npx tsc --noEmit` and `npx eslint <your files>`.
- Tick your rows in `RBAC_STATUS.md` as you finish them (re-read the file right before each
  edit; other agents edit it too).
