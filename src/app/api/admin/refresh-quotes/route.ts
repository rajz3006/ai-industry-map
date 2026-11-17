import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/guard";
import { invalidateSharedQuotes } from "@/lib/serverQuotes";

// Admin "Refresh now": drops the shared quote snapshot so the next /api/quote request (from
// anyone, on any server instance) refetches from upstream instead of waiting out the interval.
export const POST = withAuth(
  async () => {
    await invalidateSharedQuotes();
    return NextResponse.json({ ok: true });
  },
  { admin: true }
);
