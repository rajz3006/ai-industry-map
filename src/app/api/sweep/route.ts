import { NextResponse } from "next/server";
import { AlpacaError } from "@/lib/alpaca";
import { withAuth } from "@/lib/auth/guard";
import { publicErrorMessage } from "@/lib/safeError";
import { servedSymbolOrNull, UNKNOWN_SYMBOL_ERROR } from "@/lib/servedSymbols";
import { getSweepList, getSweepPooled, getSweepSymbol } from "@/lib/sweep/service";

export type {
  SweepListResponse,
  SweepPooledResponse,
  SweepSymbolResponse,
} from "@/lib/sweep/apiTypes";

// Sweep Setups tab.
//   GET /api/sweep              → SweepListResponse (also ?view=list)
//   GET /api/sweep?symbol=MSFT  → SweepSymbolResponse (snapshot + full backtest)
//   GET /api/sweep?view=pooled  → SweepPooledResponse (pooled stats + $100,000 portfolio run)
// List and pooled come from one pass over the universe (load bars → engine → reports) and are
// cached per completed session; a cold pass loads ~94 symbols × 10 years from Alpaca. 60 s is
// the ceiling the other heavy routes use (see /api/evaluate for the Vercel plan note).
export const maxDuration = 60;

export const GET = withAuth(
  async (req) => {
    const url = new URL(req.url);
    const rawSymbol = url.searchParams.get("symbol");
    const view = url.searchParams.get("view") ?? "list";
    try {
      if (rawSymbol !== null) {
        const symbol = servedSymbolOrNull(rawSymbol);
        if (!symbol) return NextResponse.json({ error: UNKNOWN_SYMBOL_ERROR }, { status: 400 });
        return NextResponse.json(await getSweepSymbol(symbol));
      }
      if (view === "pooled") return NextResponse.json(await getSweepPooled());
      if (view === "list") return NextResponse.json(await getSweepList());
      return NextResponse.json({ error: "Unknown view: use list or pooled." }, { status: 400 });
    } catch (err) {
      const status = err instanceof AlpacaError ? err.status ?? 502 : 500;
      return NextResponse.json({ error: publicErrorMessage(err, "Unknown error running the sweep scan") }, { status });
    }
  },
  { tabs: "sweep", rateLimit: { bucket: "sweep", limit: 60, windowSec: 300 } }
);
