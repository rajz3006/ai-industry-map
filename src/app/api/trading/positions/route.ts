import { NextResponse } from "next/server";
import { AlpacaError } from "@/lib/alpaca";
import { alpacaGetPositions } from "@/lib/alpacaTrading";
import { withAuth } from "@/lib/auth/guard";
import { publicErrorMessage } from "@/lib/safeError";

// No caching here (unlike /api/trading/account): unrealized P/L is the number the user is
// actively watching while deciding whether to close a position, so it should always be fresh.
export const GET = withAuth(
  async () => {
    try {
      const positions = await alpacaGetPositions();
      return NextResponse.json({ positions });
    } catch (err) {
      const status = err instanceof AlpacaError ? err.status ?? 502 : 500;
      return NextResponse.json(
        { error: publicErrorMessage(err, "Unknown error fetching positions") },
        { status }
      );
    }
  },
  { admin: true }
);
