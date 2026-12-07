// Auth for /api/cron/durable. Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` when the
// CRON_SECRET env var is set on the project. No secret configured → every call is refused.
//
// Relative imports with `.ts` extensions and no `next/*` imports: runs under `node --test`.

import { timingSafeEqual } from "node:crypto";

export function cronAuthorized(authorization: string | null | undefined, secret: string | undefined = process.env.CRON_SECRET): boolean {
  const s = secret?.trim();
  if (!s || s.length < 16 || !authorization) return false;
  const want = Buffer.from(`Bearer ${s}`);
  const got = Buffer.from(authorization);
  return got.length === want.length && timingSafeEqual(got, want);
}
