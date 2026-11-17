import { NextResponse } from "next/server";
import { alpacaGetBars, getAlpacaCreds, type AlpacaBar } from "@/lib/alpaca";
import { withAuth } from "@/lib/auth/guard";
import { getOrLoad } from "@/lib/sharedCache";
import { servedSymbolOrNull, UNKNOWN_SYMBOL_ERROR } from "@/lib/servedSymbols";
import { publicErrorMessage } from "@/lib/safeError";

export type Range = "1D" | "5D" | "1M" | "6M" | "YTD" | "1Y" | "5Y";

export interface CandlePoint {
  time: number; // unix seconds
  value: number; // close price
}

export interface CandlesResult {
  points: CandlePoint[];
  resolution: string;
}

const RANGE_CONFIG: Record<
  Range,
  { timeframe: string; fromMs: (now: number) => number; ttlMs: number; sessionDays?: number }
> = {
  // 1D/5D fetch a wider buffer window (to safely cover weekends/holidays) and then get
  // trimmed below to exactly the N most recent *trading* sessions via `sessionDays` — a
  // fixed calendar lookback alone over/under-shoots whenever the window crosses a holiday.
  "1D": { timeframe: "5Min", fromMs: (now) => now - 10 * 24 * 3600_000, ttlMs: 30_000, sessionDays: 1 },
  "5D": { timeframe: "15Min", fromMs: (now) => now - 14 * 24 * 3600_000, ttlMs: 60_000, sessionDays: 5 },
  "1M": { timeframe: "1Hour", fromMs: (now) => now - 32 * 24 * 3600_000, ttlMs: 5 * 60_000 },
  "6M": { timeframe: "1Day", fromMs: (now) => now - 185 * 24 * 3600_000, ttlMs: 15 * 60_000 },
  YTD: {
    timeframe: "1Day",
    fromMs: () => new Date(new Date().getUTCFullYear(), 0, 1).getTime(),
    ttlMs: 15 * 60_000,
  },
  "1Y": { timeframe: "1Day", fromMs: (now) => now - 370 * 24 * 3600_000, ttlMs: 15 * 60_000 },
  "5Y": { timeframe: "1Week", fromMs: (now) => now - 5 * 370 * 24 * 3600_000, ttlMs: 60 * 60_000 },
};

const NY_DATE_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }); // "YYYY-MM-DD"

/** Trims bars down to the N most recent distinct *trading* days (NYSE-local calendar
 * date), so "1D" means "the latest session" and "5D" means "the latest 5 sessions" —
 * not "the last N*24h", which over-includes across weekends/holidays. */
function trimToRecentSessions(bars: AlpacaBar[], sessionDays: number): AlpacaBar[] {
  const dateKeys = bars.map((b) => NY_DATE_FMT.format(new Date(b.t)));
  const distinctDates = Array.from(new Set(dateKeys));
  const keep = new Set(distinctDates.slice(-sessionDays));
  return bars.filter((_, i) => keep.has(dateKeys[i]));
}

function isRange(v: string | null): v is Range {
  return !!v && v in RANGE_CONFIG;
}

// Unknown symbols/ranges with no bars are remembered briefly so they cannot be used to hit
// Alpaca on every request.
const EMPTY_TTL_MS = 60_000;
// An upstream failure (Alpaca 4xx/5xx, network) is remembered briefly too: without this every
// repeat of a failing request was a fresh Alpaca call.
const FAILURE_TTL_MS = 30_000;

/** What the shared cache holds per symbol+range: bars, "no bars" (null), or a remembered failure. */
type CachedCandles = CandlesResult | { failed: string } | null;

export const GET = withAuth(
  async (req) => {
    const rawSymbol = req.nextUrl.searchParams.get("symbol");
    const rangeParam = req.nextUrl.searchParams.get("range");
    const range: Range = isRange(rangeParam) ? rangeParam : "1M";

    if (!rawSymbol?.trim()) {
      return NextResponse.json({ error: "Missing required 'symbol' query param" }, { status: 400 });
    }
    // Refused before any upstream call: see src/lib/servedSymbols.ts.
    const symbol = servedSymbolOrNull(rawSymbol);
    if (!symbol) return NextResponse.json({ error: UNKNOWN_SYMBOL_ERROR }, { status: 400 });
    if (!getAlpacaCreds()) {
      return NextResponse.json({
        error: "ALPACA_API_KEY/ALPACA_SECRET_KEY are not configured. Set them to enable chart history.",
      });
    }

    const cfg = RANGE_CONFIG[range];
    try {
      // Shared across users and server instances: one Alpaca request per symbol+range per ttl.
      const { value: result } = await getOrLoad<CachedCandles>(
        `candles:${symbol}:${range}`,
        cfg.ttlMs,
        async () => {
          const now = Date.now();
          let bars: AlpacaBar[];
          try {
            bars = await alpacaGetBars(symbol, {
              timeframe: cfg.timeframe,
              start: new Date(cfg.fromMs(now)).toISOString(),
              end: new Date(now).toISOString(),
              limit: 10000,
              adjustment: "split",
            });
          } catch (err) {
            return { failed: publicErrorMessage(err, "Unknown error fetching candles") };
          }
          if (bars.length === 0) return null;
          if (cfg.sessionDays) {
            bars = trimToRecentSessions(bars, cfg.sessionDays);
          }
          const points: CandlePoint[] = bars.map((b) => ({ time: Math.floor(new Date(b.t).getTime() / 1000), value: b.c }));
          return { points, resolution: cfg.timeframe };
        },
        { ttlMsFor: (v) => (v === null ? EMPTY_TTL_MS : "failed" in v ? FAILURE_TTL_MS : undefined) }
      );
      if (result && "failed" in result) return NextResponse.json({ error: result.failed });
      if (!result) {
        return NextResponse.json({
          error: "No historical data available for this symbol/range (may be outside IEX free-feed coverage).",
        });
      }
      return NextResponse.json(result);
    } catch (err) {
      return NextResponse.json({ error: publicErrorMessage(err, "Unknown error fetching candles") });
    }
  },
  { anyTab: true, rateLimit: { bucket: "candles", limit: 120, windowSec: 60 } }
);
