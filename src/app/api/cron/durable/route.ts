import { NextResponse, type NextRequest } from "next/server";
import { cronAuthorized } from "@/lib/durable/cronAuth";
import { runDurableCron } from "@/lib/durable/service";

// Daily "Durable rotation" run (vercel.json crons: "30 22 * * 1-5" = after the close all year).
// Vercel Cron sends `Authorization: Bearer ${CRON_SECRET}`; anything else gets 401. The proxy lets
// this path through without a session (src/proxy.ts PUBLIC_API) because the bearer check is here.
// The run is idempotent per session, skips weekends and holidays, and in paper mode trades only on
// the Alpaca paper endpoint (src/lib/durable/run.ts).
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest) {
  if (!cronAuthorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Not authorized." }, { status: 401, headers: NO_STORE });
  }
  try {
    const out = await runDurableCron();
    return NextResponse.json(
      { status: out.status, message: out.message, session: out.session, orders: out.snapshot?.orders.length ?? 0 },
      { status: out.http, headers: NO_STORE }
    );
  } catch (err) {
    // No upstream text and no keys in the answer; the server log gets the message only.
    console.error("[durable] run failed:", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "The run failed. See the server log." }, { status: 500, headers: NO_STORE });
  }
}
