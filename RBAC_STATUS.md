# RBAC + multi-user sign-in — status tracker

Design contract: [docs/RBAC_DESIGN.md](docs/RBAC_DESIGN.md) · Branch: `feat/rbac-auth`

Legend: ⬜ not started · 🟡 in progress · ✅ done · ❌ blocked (add a note)

## Phase 0 — Design (lead)

| # | Item | Status | Notes |
|---|---|---|---|
| 0.1 | Exposure assessment of the live app | ✅ | Single shared password, Trade Desk open to any login, shared free-tier quotas |
| 0.2 | Design contract written | ✅ | docs/RBAC_DESIGN.md |
| 0.3 | Feature branch created | ✅ | feat/rbac-auth |

## Phase 1 — Foundation (agent A)

| # | Item | Status | Notes |
|---|---|---|---|
| 1.1 | KV store: interface + file / Upstash / memory backends | ✅ | `AIMAP_DATA_DIR` overrides the file dir; `setKvForTests()` for injection |
| 1.2 | Auth types + tab definitions + default matrix | ✅ |  |
| 1.3 | Password hashing (scrypt) | ✅ |  |
| 1.4 | Signed session cookie (sign / verify / secret derivation) | ✅ | `iat`/`exp` are epoch seconds; `v` is always a number |
| 1.5 | Users module (create, lookup, update, delete, admin env account, stats) | ✅ |  |
| 1.6 | App config module (matrix, refresh interval, sign-up mode) | ✅ | 10 s cache; stale-on-error |
| 1.7 | Rate limiter | ✅ |  |
| 1.8 | Guards: getSessionUser / requireUser / requireTab / requireAdmin / withAuth | ✅ | adds `anyTab` option, `getSessionInfo()`, `checkOrigin()`, cookie helpers |
| 1.9 | Proxy: session gate replaces Basic Auth | ✅ | enforced in dev too; `/login?reauth=1` clears a stale cookie |
| 1.10 | Auth API: signup, login, logout, session, password | ✅ | smoke-tested with curl against the dev server |
| 1.11 | Admin API: users (list/patch/delete), config (get/put) | ✅ | smoke-tested with curl against the dev server |
| 1.12 | Unit tests (`node --test`) for store, password, session, users, config, rate limit | ✅ | 107 tests, `npm test` |
| 1.13 | `.env.example` + `.gitignore` updated | ✅ | `.gitignore` unchanged (`/.cache/` already ignored) |

## Phase 2 — Parallel build

### Agent B — API enforcement + shared refresh

| # | Item | Status | Notes |
|---|---|---|---|
| 2B.1 | Every existing `/api/*` route wrapped with the correct entitlement | ✅ | all 20 route files export `withAuth` handlers; curl matrix (anon 401 / user 403 / admin 200) run against dev |
| 2B.2 | Route → tab table verified against real component usage | ✅ | 4 corrections (entry-range, earnings-research, movers, movers/trend+news+signals) — see design doc |
| 2B.3 | All `s-maxage` headers removed; guarded responses `private, no-store` | ✅ | `/api/desk` wildcard CORS + OPTIONS removed too |
| 2B.4 | `sharedCache` (KV + in-memory L1 + in-flight dedupe) | ✅ | `src/lib/sharedCache.ts`; KV `nx` lock, generation-based `invalidate()` |
| 2B.5 | Quotes served from one shared snapshot per admin interval | ✅ | `src/lib/quoteSnapshot.ts`; header `X-Quotes-As-Of`; 200 concurrent requests / 2 users → 1 snapshot load on dev |
| 2B.6 | Per-user rate limits on quota-spending routes | ✅ | limits listed in the design doc route table |
| 2B.7 | Admin "refresh now" endpoint | ✅ | `POST /api/admin/refresh-quotes` → `{ ok: true }` |
| 2B.8 | Unit tests for sharedCache | ✅ | `tests/sharedCache.test.ts`, 23 tests (130 total pass) |

### Agent C — Sign-in pages + admin console

| # | Item | Status | Notes |
|---|---|---|---|
| 2C.1 | `/login` page | ✅ | `?next=` sanitized, `?reauth=1` note; browser-tested (headless Chrome) |
| 2C.2 | `/signup` page (incl. pending-approval and closed states) | ✅ | pending + closed + duplicate states browser-tested; page pre-reads signupMode as a hint |
| 2C.3 | `/admin` page shell + access check | ✅ | non-admin → `/`, stale session → `/login?reauth=1` |
| 2C.4 | Admin: users table, stats, role/status change, reset password, delete | ✅ | browser-tested: approve, role, reset password, delete, filter |
| 2C.5 | Admin: role × tab matrix editor | ✅ | save / discard / reset-to-defaults, beforeunload prompt when dirty |
| 2C.6 | Admin: refresh interval + sign-up mode + storage warning | ✅ | storage warning not seen live (dev store is persistent) — code-read only |
| 2C.7 | Light/dark theme + mobile layout | ✅ | `src/app/auth.css`; users table → cards under 720px; no page overflow at 390px |

### Agent D — Main app gating

| # | Item | Status | Notes |
|---|---|---|---|
| 2D.1 | `/` server component loads session and passes it to the app | ✅ | `SessionProvider` + `useSession()` / `useHasTab()` / `useIsAdmin()`; verified with curl |
| 2D.2 | Tabs filtered by entitlement; safe default view; empty state | ✅ | view derived per render; Map / Overview sections unmounted without the tab; verified with curl |
| 2D.3 | User menu (name, role, admin link, change password, sign out) | ✅ | `UserMenu` + `ChangePasswordDialog` (native `<dialog>`); interaction verified by code reading only |
| 2D.4 | Refresh dropdown removed; admin-set interval drives polling | ✅ | read-only "Refresh: 5 min"; `X-Quotes-As-Of` honoured when present; verified with curl |
| 2D.5 | Order buttons hidden for non-admins | ✅ | Stock Picker ticket is a calculator for non-admins; no other `/api/trading` use outside Trade Desk |
| 2D.6 | Client handles 401 (redirect to login) and 403 gracefully | ✅ | one `window.fetch` wrapper (`src/hooks/authFetch.ts`); verified by code reading only |

## Phase 3 — Verification (lead + review agent)

| # | Item | Status | Notes |
|---|---|---|---|
| 3.1 | `tsc`, `eslint`, unit tests, `next build` all pass | ✅ | tsc clean, eslint clean on project files, 130/130 unit tests, `next build` succeeds |
| 3.2 | End-to-end: sign up two users, each gets own login | ✅ | Two sign-ups → two distinct accounts and sessions; cross-password login 401 |
| 3.3 | End-to-end: user cannot call an API for a tab they lack (403) | ✅ | Default user: 403 on opportunities, closing, evaluate, filings, backtest, trading/*, desk, admin/* |
| 3.4 | End-to-end: admin changes matrix → user's tabs change | ✅ | Matrix + role change applied to open sessions within ~30 s, no re-login; disable → 401 and sign-out |
| 3.5 | End-to-end: N users polling → one upstream quote fetch per interval | ✅ | All users receive the same snapshot time; 200 requests → 1 upstream load per interval (unit + live) |
| 3.6 | Independent security review of auth code | ✅ | 11 findings (3 high, 5 medium, 3 low/hardening) |
| 3.7 | Review findings fixed | ✅ | Findings 1–11 fixed and re-tested (unit tests + live curl against dev); details in "Phase 3 hardening" in the design doc. Not verifiable off Vercel: the on-Vercel client-address rule and the static-path fix on Vercel's own routing (unit-tested / dev-tested only) |

## Phase 4 — Owner actions (not automated)

| # | Item | Status | Notes |
|---|---|---|---|
| 4.1 | Add an Upstash Redis store to the Vercel project (injects `KV_REST_API_*`) | ✅ | Store `aimap-kv` provisioned and connected to Production; KV_REST_API_URL / KV_REST_API_TOKEN injected. Not yet exercised by the app (needs a deploy) |
| 4.2 | Set `SESSION_SECRET` and `ADMIN_EMAIL` in Vercel | ✅ | `SESSION_SECRET` (random, 64 chars) set as a sensitive Production variable. `ADMIN_EMAIL` not set: admin signs in with the existing `ADMIN_USERNAME`. Preview deployments have no secret, so they refuse all sign-ins |
| 4.3 | Review, commit, deploy | ✅ | Committed (8553385 + .vercelignore fix) on feat/rbac-auth, deployed to myaiprobe.vercel.app on 2026-11-16. Live smoke test passed: sign-up, session, role limits, login; Upstash persistence confirmed. Not pushed to GitHub, not merged to main |
