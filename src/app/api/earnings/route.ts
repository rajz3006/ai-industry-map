import { NextResponse } from "next/server";
import { getFinnhubKey } from "@/lib/finnhub";
import { fetchEarnings, fetchEarningsMap, type EarningsEvent, type EarningsMap, type EarningsResult } from "@/lib/serverEarnings";
import { withAuth } from "@/lib/auth/guard";
import { parseSymbolBatch, servedSymbolOrNull, UNKNOWN_SYMBOL_ERROR } from "@/lib/servedSymbols";

// The client (useEarnings → fetchInChunks) sends 8 symbols per request; 20 leaves headroom
// without letting one request fan out into a hundred upstream calls.
const MAX_SYMBOLS_PER_REQUEST = 20;

export type { EarningsEvent, EarningsMap, EarningsResult };

export const GET = withAuth(
  async (req) => {
    // Batch mode: ?symbols=AAPL,MSFT — returns a map. Single mode: ?symbol=AAPL.
    const symbolsParam = req.nextUrl.searchParams.get("symbols");
    const singleParam = req.nextUrl.searchParams.get("symbol")?.trim().toUpperCase();

    if (!symbolsParam && !singleParam) {
      return NextResponse.json({ error: "Missing required 'symbol' or 'symbols' query param" }, { status: 400 });
    }

    // Only symbols on the map are served: anything else would cost a Finnhub call and a cache
    // entry per invented ticker (see src/lib/servedSymbols.ts).
    const batch = symbolsParam ? parseSymbolBatch(symbolsParam, MAX_SYMBOLS_PER_REQUEST) : null;
    if (batch?.tooMany) {
      return NextResponse.json({ error: `Too many symbols in one request (max ${MAX_SYMBOLS_PER_REQUEST}).` }, { status: 400 });
    }
    const single = batch ? null : servedSymbolOrNull(singleParam);
    if (!batch && !single) {
      return NextResponse.json({ error: UNKNOWN_SYMBOL_ERROR }, { status: 400 });
    }
    const rejected: Record<string, { error: string }> = Object.fromEntries(
      (batch?.rejected ?? []).map((s) => [s, { error: UNKNOWN_SYMBOL_ERROR }])
    );

    if (!getFinnhubKey()) {
      const noKey = { error: "FINNHUB_API_KEY is not configured. Set it to enable live data." };
      if (batch) {
        // Batch mode: return a per-symbol map so the client hook can merge it directly.
        const map: Record<string, { error: string }> = { ...rejected };
        for (const s of batch.served) map[s] = noKey;
        return NextResponse.json(map);
      }
      return NextResponse.json(noKey);
    }

    if (single) {
      // Backward-compatible single-symbol response shape.
      return NextResponse.json(await fetchEarnings(single));
    }

    const served = batch?.served ?? [];
    const body = served.length > 0 ? await fetchEarningsMap(served) : {};
    return NextResponse.json({ ...rejected, ...body });
  },
  { anyTab: true, rateLimit: { bucket: "earnings", limit: 60, windowSec: 60 } }
);
