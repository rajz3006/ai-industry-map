import { NextResponse } from "next/server";
import { AlpacaError } from "@/lib/alpaca";
import { withAuth } from "@/lib/auth/guard";
import { getOrLoad } from "@/lib/sharedCache";
import { loadBarSet, resolveSessionDate, computeSessionMovers, type CategoryTrend } from "@/lib/moversData";
import { fetchTrustedCompanyNews } from "@/lib/companyNews";
import type { NewsArticle } from "@/app/api/news/route";
import { publicErrorMessage } from "@/lib/safeError";

// Enough names per side to surface a real theme without burning the shared Finnhub
// rate-limit budget (each symbol costs one company-news call, see src/lib/finnhub.ts).
const SYMBOLS_PER_SIDE = 4;
const MAX_ARTICLES_PER_SIDE = 7;
const CACHE_TTL_MS = 20 * 60_000;
// A layer averaging less than this is normal day-to-day noise, not "today's story".
const MIN_THEME_AVG_PCT = 1;
const MIN_THEME_COUNT = 2;

export interface TopTheme {
  layer: string;
  avgChangePercent: number;
  count: number;
}

export interface MoversNewsResponse {
  date: string;
  topTheme: TopTheme | null;
  movers: NewsArticle[];
  losers: NewsArticle[];
}

function pickTopTheme(categoryTrends: CategoryTrend[]): TopTheme | null {
  if (categoryTrends.length === 0) return null;
  const top = categoryTrends[0];
  const bottom = categoryTrends[categoryTrends.length - 1];
  const candidate = Math.abs(bottom.avgChangePercent) > Math.abs(top.avgChangePercent) ? bottom : top;
  if (Math.abs(candidate.avgChangePercent) < MIN_THEME_AVG_PCT || candidate.count < MIN_THEME_COUNT) return null;
  return candidate;
}

async function trustedNewsForSymbols(symbols: string[]): Promise<NewsArticle[]> {
  const perSymbol = await Promise.all(
    symbols.map((s) => fetchTrustedCompanyNews(s).then((r) => r.articles).catch(() => [] as NewsArticle[]))
  );
  const seen = new Set<string>();
  const merged: NewsArticle[] = [];
  for (const list of perSymbol) {
    for (const article of list) {
      if (seen.has(article.url)) continue;
      seen.add(article.url);
      merged.push(article);
    }
  }
  merged.sort((a, b) => b.datetime - a.datetime);
  return merged.slice(0, MAX_ARTICLES_PER_SIDE);
}

export const GET = withAuth(
  async (req) => {
    const requestedDate = req.nextUrl.searchParams.get("date");

    try {
      const { bySymbol, dates } = await loadBarSet();
      if (dates.length < 2) {
        return NextResponse.json({ error: "Not enough historical bar data available yet" }, { status: 503 });
      }

      const targetDate = resolveSessionDate(dates, requestedDate);
      const targetIdx = dates.indexOf(targetDate);
      if (targetIdx < 1) {
        return NextResponse.json({ error: "No prior session available for comparison on this date" }, { status: 404 });
      }
      const prevDate = dates[targetIdx - 1];

      // One digest per session date for everyone (and every server instance): each build costs
      // up to 8 Finnhub company-news calls. `targetDate` is always a real session date from the
      // bar set, so the key space is bounded no matter what `?date=` a caller sends.
      const { value: response } = await getOrLoad<MoversNewsResponse>(
        `moversNews:${targetDate}`,
        CACHE_TTL_MS,
        async () => {
          const { movers, categoryTrends } = computeSessionMovers(bySymbol, targetDate, prevDate);

          const seen = new Set<string>();
          const bySymbolOnce = movers.filter((m) => {
            if (seen.has(m.symbol)) return false;
            seen.add(m.symbol);
            return true;
          });
          const gainerSymbols = bySymbolOnce.slice(0, SYMBOLS_PER_SIDE).map((m) => m.symbol);
          const loserSymbols = bySymbolOnce.slice(-SYMBOLS_PER_SIDE).map((m) => m.symbol).reverse();

          const [moversNews, losersNews] = await Promise.all([
            trustedNewsForSymbols(gainerSymbols),
            trustedNewsForSymbols(loserSymbols),
          ]);

          return {
            date: targetDate,
            topTheme: pickTopTheme(categoryTrends),
            movers: moversNews,
            losers: losersNews,
          };
        }
      );
      return NextResponse.json(response);
    } catch (err) {
      const status = err instanceof AlpacaError ? err.status ?? 502 : 500;
      return NextResponse.json(
        { error: publicErrorMessage(err, "Unknown error fetching movers news") },
        { status }
      );
    }
  },
  { tabs: "movers", rateLimit: { bucket: "movers-news", limit: 60, windowSec: 60 } }
);
