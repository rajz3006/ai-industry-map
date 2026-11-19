import { NextResponse } from "next/server";
import { getBalanceScreen } from "@/lib/balanceScreen/service";
import { withAuth } from "@/lib/auth/guard";
import { publicErrorMessage } from "@/lib/safeError";

export type { BalanceScreenResponse, ScreenEntry } from "@/lib/balanceScreen/service";

// Backs the Markets tab's "Cash-flow profile" filter and column. Profiles are computed from SEC
// filings and refreshed only when a company files a new 10-K/10-Q (see the service for how), in
// small batches per request — the client polls while `pending > 0`.
export const maxDuration = 60;

export const GET = withAuth(
  async () => {
    try {
      return NextResponse.json(await getBalanceScreen());
    } catch (err) {
      return NextResponse.json(
        { error: publicErrorMessage(err, "Unknown error computing cash-flow profiles") },
        { status: 500 }
      );
    }
  },
  { tabs: "markets", rateLimit: { bucket: "balance-screen", limit: 60, windowSec: 60 } }
);
