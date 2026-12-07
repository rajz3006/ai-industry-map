// Server-only Alpaca Market Data client: used for historical/intraday bars
// (Finnhub's free tier no longer serves /stock/candle). Works with paper-account
// keys — the data API is separate from the trading API and isn't paper/live gated.

const BASE_URL = process.env.ALPACA_DATA_BASE_URL?.trim() || "https://data.alpaca.markets";

export function getAlpacaCreds(): { key: string; secret: string } | null {
  const key = process.env.ALPACA_API_KEY?.trim();
  const secret = process.env.ALPACA_SECRET_KEY?.trim();
  if (!key || !secret) return null;
  return { key, secret };
}

/** Which Alpaca data feed bars come from. "iex" (the free-plan feed — a single exchange,
 * roughly 2–3% of consolidated tape volume) is the default; set ALPACA_DATA_FEED=sip on a
 * plan that includes the consolidated tape to get full-market volume. Anything that READS
 * volume (volume profiles, money flow) must disclose which feed produced it — see
 * alpacaFeedDisclosure(). */
export function alpacaDataFeed(): "iex" | "sip" {
  return process.env.ALPACA_DATA_FEED?.trim().toLowerCase() === "sip" ? "sip" : "iex";
}

/** Plain-language disclosure of what the active feed's volume figures do and don't cover,
 * for surfacing wherever volume-derived numbers are shown. */
export function alpacaFeedDisclosure(feed: "iex" | "sip"): string {
  return feed === "sip"
    ? "Volume source: SIP consolidated tape (all US exchanges)."
    : "Volume source: IEX exchange feed only (~2–3% of consolidated tape) — volume-derived levels are indicative, not full-market.";
}

export class AlpacaError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "AlpacaError";
    this.status = status;
  }
}

export interface AlpacaBar {
  t: string; // RFC-3339 timestamp
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/**
 * Multi-symbol daily bars via Alpaca's /v2/stocks/bars endpoint — one request covers every
 * symbol instead of looping per-ticker, which matters for a ~45-symbol, 6-month history pull.
 */
export async function alpacaGetMultiBars(
  symbols: string[],
  params: Record<string, string | number>,
  /** Optional overrides: `feed` (default alpacaDataFeed()) and `maxPages` (default 20). */
  opts: { feed?: "iex" | "sip"; maxPages?: number } = {}
): Promise<Record<string, AlpacaBar[]>> {
  const creds = getAlpacaCreds();
  if (!creds) {
    throw new AlpacaError("ALPACA_API_KEY/ALPACA_SECRET_KEY are not configured on the server.");
  }
  const qs = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    symbols: symbols.join(","),
    feed: opts.feed ?? alpacaDataFeed(),
  });
  const bySymbol: Record<string, AlpacaBar[]> = {};
  let pageToken: string | undefined;
  for (let page = 0; page < (opts.maxPages ?? 20); page++) {
    if (pageToken) qs.set("page_token", pageToken);
    const res = await fetch(`${BASE_URL}/v2/stocks/bars?${qs.toString()}`, {
      headers: { "APCA-API-KEY-ID": creds.key, "APCA-API-SECRET-KEY": creds.secret },
      cache: "no-store",
    });
    if (!res.ok) {
      throw new AlpacaError(`Alpaca multi-bar request failed (${res.status})`, res.status);
    }
    const data = (await res.json()) as { bars?: Record<string, AlpacaBar[]>; next_page_token?: string | null };
    for (const [sym, bars] of Object.entries(data.bars ?? {})) {
      (bySymbol[sym] ??= []).push(...bars);
    }
    pageToken = data.next_page_token ?? undefined;
    if (!pageToken) break;
  }
  return bySymbol;
}

export async function alpacaGetBars(
  symbol: string,
  params: Record<string, string | number>
): Promise<AlpacaBar[]> {
  const creds = getAlpacaCreds();
  if (!creds) {
    throw new AlpacaError("ALPACA_API_KEY/ALPACA_SECRET_KEY are not configured on the server.");
  }
  const qs = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    feed: alpacaDataFeed(),
  });
  const bars: AlpacaBar[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 5; page++) {
    if (pageToken) qs.set("page_token", pageToken);
    const res = await fetch(`${BASE_URL}/v2/stocks/${encodeURIComponent(symbol)}/bars?${qs.toString()}`, {
      headers: { "APCA-API-KEY-ID": creds.key, "APCA-API-SECRET-KEY": creds.secret },
      cache: "no-store",
    });
    if (!res.ok) {
      throw new AlpacaError(`Alpaca data request failed (${res.status}) for ${symbol}`, res.status);
    }
    const data = (await res.json()) as { bars?: AlpacaBar[]; next_page_token?: string | null };
    bars.push(...(data.bars ?? []));
    pageToken = data.next_page_token ?? undefined;
    if (!pageToken) break;
  }
  return bars;
}

export interface AlpacaSnapshot {
  latestTrade?: { p: number; t: string };
  dailyBar?: AlpacaBar;
  prevDailyBar?: AlpacaBar;
}

/** Latest trade + current and previous daily bar for every symbol in ONE request — what the
 * live quote poll uses so ~100 symbols cost a single call instead of one call per symbol. */
export async function alpacaGetSnapshots(symbols: string[]): Promise<Record<string, AlpacaSnapshot>> {
  const creds = getAlpacaCreds();
  if (!creds) {
    throw new AlpacaError("ALPACA_API_KEY/ALPACA_SECRET_KEY are not configured on the server.");
  }
  const qs = new URLSearchParams({ symbols: symbols.join(","), feed: alpacaDataFeed() });
  const res = await fetch(`${BASE_URL}/v2/stocks/snapshots?${qs.toString()}`, {
    headers: { "APCA-API-KEY-ID": creds.key, "APCA-API-SECRET-KEY": creds.secret },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new AlpacaError(`Alpaca snapshot request failed (${res.status})`, res.status);
  }
  return (await res.json()) as Record<string, AlpacaSnapshot>;
}
