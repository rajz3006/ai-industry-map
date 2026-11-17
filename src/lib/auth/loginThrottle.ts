// Failed-login throttling. Three layers, all fixed-window KV counters:
//
//   address          every attempt from one client address          20 / 10 min   (rateLimit "login-ip")
//   account+address  FAILED attempts on one account from one address  8 / 10 min
//   account          FAILED attempts on one account from anywhere    100 / hour   (stored users only)
//
// Why it is shaped this way: the previous rule ("8 attempts on an account from anywhere locks it
// for 10 minutes, counted before the password is checked") let anyone who knew an email address
// keep its owner locked out indefinitely. Now
// - only failures are counted — a correct password never moves a counter;
// - the lock that actually bites is per account AND address, so a victim signing in from their
//   own address is unaffected by someone guessing from elsewhere;
// - the account-wide counter is only a high backstop against a guesser who rotates addresses,
//   and does not exist for the admin: the owner must never be lockable by other people.
//
// The caller looks (isLoginBlocked) BEFORE verifying and records (recordLoginFailure) only after
// a failed verification. `local: true` keeps the same rules in process memory for the admin
// login while the datastore is unreachable.
//
// No `next/*` imports: unit-tested with `node --test`.

import {
  localRateLimit,
  localRateLimitPeek,
  rateKeyFor,
  rateLimit,
  rateLimitPeek,
  windowRetryAfterSec,
} from "./rateLimit.ts";

export const LOGIN_WINDOW_SEC = 10 * 60;
export const LOGIN_ADDRESS_LIMIT = 20;
export const LOGIN_PAIR_FAILURE_LIMIT = 8;
export const LOGIN_ACCOUNT_WINDOW_SEC = 60 * 60;
export const LOGIN_ACCOUNT_FAILURE_LIMIT = 100;

const PAIR_BUCKET = "login-fail";
const ACCOUNT_BUCKET = "login-fail-acct";

export interface LoginThrottleOptions {
  /** Apply the account-wide backstop (stored users). False for the admin. */
  accountBackstop: boolean;
  /** Count in this process instead of the KV (admin login during a datastore outage). */
  local?: boolean;
  nowMs?: number;
}

export interface LoginBlock {
  blocked: boolean;
  retryAfterSec: number;
}

function pairId(account: string, address: string): string {
  return rateKeyFor(`${account}|${address}`);
}

/** Whether a login attempt for `account` from `address` must be refused. Counts nothing. */
export async function isLoginBlocked(account: string, address: string, opts: LoginThrottleOptions): Promise<LoginBlock> {
  const now = opts.nowMs ?? Date.now();
  const pair = pairId(account, address);
  const acct = rateKeyFor(account);
  let pairCount: number;
  let acctCount = 0;
  if (opts.local) {
    pairCount = localRateLimitPeek(PAIR_BUCKET, pair, LOGIN_WINDOW_SEC, now);
    if (opts.accountBackstop) acctCount = localRateLimitPeek(ACCOUNT_BUCKET, acct, LOGIN_ACCOUNT_WINDOW_SEC, now);
  } else {
    const checks = [{ bucket: PAIR_BUCKET, id: pair, windowSec: LOGIN_WINDOW_SEC }];
    if (opts.accountBackstop) checks.push({ bucket: ACCOUNT_BUCKET, id: acct, windowSec: LOGIN_ACCOUNT_WINDOW_SEC });
    const counts = await rateLimitPeek(checks, now);
    pairCount = counts[0] ?? 0;
    acctCount = counts[1] ?? 0;
  }
  if (opts.accountBackstop && acctCount >= LOGIN_ACCOUNT_FAILURE_LIMIT) {
    return { blocked: true, retryAfterSec: windowRetryAfterSec(LOGIN_ACCOUNT_WINDOW_SEC, now) };
  }
  if (pairCount >= LOGIN_PAIR_FAILURE_LIMIT) {
    return { blocked: true, retryAfterSec: windowRetryAfterSec(LOGIN_WINDOW_SEC, now) };
  }
  return { blocked: false, retryAfterSec: 0 };
}

/** Counts one FAILED attempt. Call only after the credentials were checked and found wrong. */
export async function recordLoginFailure(account: string, address: string, opts: LoginThrottleOptions): Promise<void> {
  const now = opts.nowMs ?? Date.now();
  const pair = pairId(account, address);
  const acct = rateKeyFor(account);
  if (opts.local) {
    localRateLimit(PAIR_BUCKET, pair, LOGIN_PAIR_FAILURE_LIMIT, LOGIN_WINDOW_SEC, now);
    if (opts.accountBackstop) localRateLimit(ACCOUNT_BUCKET, acct, LOGIN_ACCOUNT_FAILURE_LIMIT, LOGIN_ACCOUNT_WINDOW_SEC, now);
    return;
  }
  await rateLimit(PAIR_BUCKET, pair, LOGIN_PAIR_FAILURE_LIMIT, LOGIN_WINDOW_SEC, now);
  if (opts.accountBackstop) {
    await rateLimit(ACCOUNT_BUCKET, acct, LOGIN_ACCOUNT_FAILURE_LIMIT, LOGIN_ACCOUNT_WINDOW_SEC, now);
  }
}
