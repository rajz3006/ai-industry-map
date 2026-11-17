import { NextResponse } from "next/server";
import { getFinnhubKey } from "@/lib/finnhub";
import { fetchTrustedCompanyNews } from "@/lib/companyNews";
import { withAuth } from "@/lib/auth/guard";
import { servedSymbolOrNull, UNKNOWN_SYMBOL_ERROR } from "@/lib/servedSymbols";
import { publicErrorMessage } from "@/lib/safeError";

export interface NewsArticle {
  headline: string;
  source: string;
  datetime: number; // unix seconds
  summary: string;
  url: string;
}

export interface NewsResult {
  articles: NewsArticle[];
  fetchedAt: number; // unix seconds
}

export const GET = withAuth(
  async (req) => {
    const raw = req.nextUrl.searchParams.get("symbol");
    if (!raw?.trim()) {
      return NextResponse.json({ error: "Missing or invalid 'symbol' query param" }, { status: 400 });
    }
    // Refused before any upstream call: see src/lib/servedSymbols.ts.
    const symbol = servedSymbolOrNull(raw);
    if (!symbol) return NextResponse.json({ error: UNKNOWN_SYMBOL_ERROR }, { status: 400 });
    if (!getFinnhubKey()) {
      return NextResponse.json(
        { error: "FINNHUB_API_KEY is not configured. Set it to enable live data." }
      );
    }

    try {
      const result = await fetchTrustedCompanyNews(symbol);
      return NextResponse.json(result);
    } catch (err) {
      return NextResponse.json(
        { error: publicErrorMessage(err, "Unknown error fetching news") }
      );
    }
  },
  { anyTab: true, rateLimit: { bucket: "news", limit: 120, windowSec: 60 } }
);
