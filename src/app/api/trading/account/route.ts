import { NextResponse } from "next/server";
import { AlpacaError } from "@/lib/alpaca";
import { alpacaGetAccount } from "@/lib/alpacaTrading";
import { cacheGet, cacheSet } from "@/lib/finnhub";
import { withAuth } from "@/lib/auth/guard";
import { publicErrorMessage } from "@/lib/safeError";

const CACHE_KEY = "trading:account";
const CACHE_TTL_MS = 10_000; // the tab polls this while the user watches — avoid hammering Alpaca

export const GET = withAuth(
  async () => {
    try {
      const cached = cacheGet<Awaited<ReturnType<typeof alpacaGetAccount>>>(CACHE_KEY);
      if (cached) return NextResponse.json(cached);
      const account = await alpacaGetAccount();
      cacheSet(CACHE_KEY, account, CACHE_TTL_MS);
      return NextResponse.json(account);
    } catch (err) {
      const status = err instanceof AlpacaError ? err.status ?? 502 : 500;
      return NextResponse.json(
        { error: publicErrorMessage(err, "Unknown error fetching account") },
        { status }
      );
    }
  },
  { admin: true }
);
