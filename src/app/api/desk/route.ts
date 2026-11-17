import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/guard";
import { buildDeskReadings } from "@/lib/deskData";
import { publicErrorMessage } from "@/lib/safeError";

// Live readings for the Day-Trade Desk page. Admin only (it is part of the trading tools), so it
// is same-origin + cookie-authenticated: no CORS headers and no OPTIONS handler.
export const GET = withAuth(
  async (req) => {
    const symbol = req.nextUrl.searchParams.get("symbol")?.trim().toUpperCase();
    if (!symbol || !/^[A-Z.\-]{1,10}$/.test(symbol)) {
      return NextResponse.json({ error: "Missing or invalid 'symbol' query param" }, { status: 400 });
    }
    const lite = req.nextUrl.searchParams.get("lite") === "1";
    try {
      // Alpaca's free plan allows 200 requests/min; back off and retry when a scan brushes that limit.
      for (let attempt = 0; ; attempt++) {
        try {
          return NextResponse.json(await buildDeskReadings(symbol, { lite }));
        } catch (err) {
          const status = (err as { status?: number })?.status;
          if (status !== 429 || attempt >= 3) throw err;
          await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        }
      }
    } catch (err) {
      return NextResponse.json(
        { error: publicErrorMessage(err, "Unknown error building desk readings") },
        { status: 502 }
      );
    }
  },
  { admin: true }
);
