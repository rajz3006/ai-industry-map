import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/guard";
import { isServedSymbol, UNKNOWN_SYMBOL_ERROR } from "@/lib/servedSymbols";
import { parseSymbolsParam } from "@/lib/quoteSnapshot";
import { getSharedQuotes, type QuoteMap, type QuoteResult } from "@/lib/serverQuotes";

export type { QuoteResult, QuoteMap };

// Answered from the app-wide quote snapshot (one upstream fetch per admin-configured interval
// for everyone — see src/lib/quoteSnapshot.ts), never by a per-request upstream call.
// `X-Quotes-As-Of` is the epoch-ms load time of the oldest snapshot used, so the client can
// show a truthful "Prices updated …".
export const GET = withAuth(
  async (req, _ctx, user) => {
    const symbolsParam = req.nextUrl.searchParams.get("symbols");
    if (!symbolsParam) {
      return NextResponse.json({ error: "Missing required 'symbols' query param" }, { status: 400 });
    }
    const requested = parseSymbolsParam(symbolsParam);
    // Symbols outside the map are an admin-only convenience (budgeted in quoteSnapshot.ts). For
    // everyone else they get an `{ error }` entry without touching the snapshot service, so a
    // signed-up user cannot spend upstream lookups or cache entries on invented tickers.
    const lookup = user.role === "admin" ? requested : requested.filter(isServedSymbol);
    const { body, asOf } = await getSharedQuotes(lookup);
    const full: QuoteMap = Object.fromEntries(requested.map((s) => [s, body[s] ?? { error: UNKNOWN_SYMBOL_ERROR }]));
    return NextResponse.json(full, { headers: { "X-Quotes-As-Of": String(asOf) } });
  },
  { anyTab: true, rateLimit: { bucket: "quote", limit: 120, windowSec: 60 } }
);
