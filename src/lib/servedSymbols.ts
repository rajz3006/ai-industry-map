// The one answer to "is this a symbol this app serves?" for every route that would spend an
// upstream call (and a cache entry) on a symbol taken from the query string.
//
// The legitimate universe is exactly the US-listed tickers on the map (`allUSSymbols`): every
// list the UI can open the stock drawer from — Daily movers, Opportunities, Stock Picker,
// Catalyst Radar, Evaluator, Markets, the map dossier — is built server-side from that same
// table (`allTickerRows` filtered to `isUS`); none of them is a market-wide screener. So a
// request for anything else cannot come from a click in the app, and is refused before any
// provider is called. If a route ever starts emitting symbols from outside the map, it must be
// added here (e.g. a bounded "recently emitted" set) or its rows will 400 in the drawer.
//
// Relative import with the `.ts` extension and no `next/*`: unit-tested with `node --test`.

import { allUSSymbols } from "../data/tickers.ts";

const SERVED: ReadonlySet<string> = new Set(allUSSymbols.map((s) => s.toUpperCase()));

/** Message used by every route for a symbol outside the universe. */
export const UNKNOWN_SYMBOL_ERROR = "Unknown symbol: not one of the companies tracked on this map.";

/** Trimmed + upper-cased; null for anything that is not a non-empty string. */
export function normalizeSymbol(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toUpperCase();
  return s.length > 0 ? s : null;
}

/** True only for a symbol in the tracked universe (case-insensitive). */
export function isServedSymbol(symbol: unknown): symbol is string {
  const s = normalizeSymbol(symbol);
  return s !== null && SERVED.has(s);
}

/** `?symbol=` → the served symbol, or null (missing, malformed, or outside the universe). */
export function servedSymbolOrNull(raw: string | null | undefined): string | null {
  const s = normalizeSymbol(raw);
  return s !== null && SERVED.has(s) ? s : null;
}

export interface SymbolBatch {
  /** Requested symbols that are served — de-duplicated, request order. */
  served: string[];
  /** Requested symbols that are not (each gets an `{ error }` entry, never an upstream call). */
  rejected: string[];
  /** More distinct symbols than `max` were sent; the route answers 400. */
  tooMany: boolean;
}

/** `?symbols=a,b,c` split into served / rejected. Nothing beyond `max` distinct entries is kept. */
export function parseSymbolBatch(param: string, max: number): SymbolBatch {
  const distinct = Array.from(
    new Set(
      param
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    )
  );
  const tooMany = distinct.length > max;
  const considered = distinct.slice(0, max);
  return {
    served: considered.filter((s) => SERVED.has(s)),
    rejected: considered.filter((s) => !SERVED.has(s)),
    tooMany,
  };
}

/** Size of the universe (for tests and sanity checks). */
export function servedSymbolCount(): number {
  return SERVED.size;
}
