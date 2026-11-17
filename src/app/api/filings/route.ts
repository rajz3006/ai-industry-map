import { NextResponse } from "next/server";
import { mapWithConcurrency } from "@/lib/finnhub";
import { allUSSymbols } from "@/data/tickers";
import { fetchRecentFilingsForSymbol, type FilingEvent } from "@/lib/secFilings";
import { withAuth } from "@/lib/auth/guard";
import { parseSymbolBatch } from "@/lib/servedSymbols";
import { publicErrorMessage } from "@/lib/safeError";

export type { FilingEvent };

export interface FilingsResponse {
  sinceDate: string;
  filings: FilingEvent[];
  unavailable: string[];
  fetchedAt: number;
}

const DEFAULT_DAYS = 10;
const MAX_DAYS = 30;
// The app's own client (useFilings) never sends `symbols` (it takes the whole universe); an
// explicit list is capped small and limited to tracked symbols so it cannot be used to walk
// EDGAR for arbitrary tickers on the owner's behalf.
const MAX_REQUESTED_SYMBOLS = 20;
const SYMBOL_CONCURRENCY = 4; // each unit does 1 submissions fetch + up to 3 Form-4 XML fetches

export const GET = withAuth(
  async (req) => {
    const daysParam = Number(req.nextUrl.searchParams.get("days"));
    const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.min(daysParam, MAX_DAYS) : DEFAULT_DAYS;
    const symbolsParam = req.nextUrl.searchParams.get("symbols");
    const batch = symbolsParam ? parseSymbolBatch(symbolsParam, MAX_REQUESTED_SYMBOLS) : null;
    if (batch?.tooMany) {
      return NextResponse.json({ error: `Too many symbols in one request (max ${MAX_REQUESTED_SYMBOLS}).` }, { status: 400 });
    }
    const symbols = batch ? batch.served : allUSSymbols;

    const since = new Date();
    since.setUTCDate(since.getUTCDate() - days);
    const sinceDate = since.toISOString().slice(0, 10);

    const unavailable: string[] = (batch?.rejected ?? []).map((s) => `${s}: not a tracked symbol`);
    const perSymbol = await mapWithConcurrency(symbols, SYMBOL_CONCURRENCY, async (symbol) => {
      try {
        return await fetchRecentFilingsForSymbol(symbol, sinceDate);
      } catch (err) {
        unavailable.push(`${symbol}: ${publicErrorMessage(err, "unknown error")}`);
        return [];
      }
    });

    const filings = perSymbol.flat().sort((a, b) => (a.filingDate < b.filingDate ? 1 : -1));

    const response: FilingsResponse = {
      sinceDate,
      filings,
      unavailable,
      fetchedAt: Math.floor(Date.now() / 1000),
    };
    return NextResponse.json(response);
  },
  { tabs: "catalyst", rateLimit: { bucket: "filings", limit: 30, windowSec: 300 } }
);
