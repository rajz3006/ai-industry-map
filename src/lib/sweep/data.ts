// Sweep Setups data layer: completed-session daily bars, split-adjusted (prices AND volume),
// NOT dividend-adjusted, so pool levels match the chart a trader sees. A separate total-return
// close series (dividends too) exists only for the buy-and-hold baseline.
//
//   provider (Alpaca, SIP feed)  →  mapAlpacaBars (ET session date, completed sessions only)
//   →  shared cache, one key per symbol per completed session  →  checkBars (DATA_ERROR or ok)
//
// Feed: SIP (consolidated tape). The strategy's volume rules need consolidated volume, and the
// IEX feed has no daily history before 2020 at all. Alpaca refuses SIP data newer than 15
// minutes on the free plan; the completed-session rule (bars are final 30 minutes after the
// close) keeps every request outside that window. SIP history starts 2016-01-04.
//
// Cache: a full per-symbol refetch once per completed session (the key carries the session
// date, so a new close means a new key). The spec's "re-fetch the last 10 sessions" is not
// needed: one universe refresh is ~40 Alpaca requests and a few seconds, and a full refetch also
// picks up late vendor corrections and new split adjustments with no extra logic.
//
// Relative imports with `.ts` extensions and no `next/*` imports: runs under `node --test`.

import { AlpacaError, alpacaGetMultiBars, getAlpacaCreds, type AlpacaBar } from "../alpaca.ts";
import { getOrLoad as sharedGetOrLoad } from "../sharedCache.ts";
import type { CacheResult, GetOrLoadOptions } from "../sharedCache.ts";
import { upstashEnv } from "../store/kv.ts";
import {
  DEFAULT_BUFFER_MIN,
  easternDate,
  easternParts,
  holidayName,
  isTradingDay,
  lastCompletedSession,
  nextSessionCompletion,
  tradingDaysBetween,
} from "./calendar.ts";
import type { SweepBar } from "./types.ts";

export type { SweepBar };

/** A total-return (split + dividend adjusted) close, for the buy-and-hold baseline only. */
export interface TotalReturnClose {
  date: string;
  close: number;
}

/** A stock split. `ratio` = new shares per old share (10 for 10-for-1, 0.1 for 1-for-10). */
export interface SplitEvent {
  date: string;
  ratio: number;
}

export type DataCheckResult =
  | { ok: true; bars: SweepBar[]; notes: string[] }
  | { ok: false; reason: string };

export interface DailyBarProvider {
  readonly name: string;
  readonly feed: "sip" | "iex";
  /** Split-adjusted bars for completed sessions in [start, end], ascending. */
  getDailyBars(symbol: string, start: string, end: string): Promise<SweepBar[]>;
  /** The same for many symbols; a symbol with no data maps to []. */
  getDailyBarsMany(symbols: string[], start: string, end: string): Promise<Record<string, SweepBar[]>>;
  /** Split + dividend adjusted closes, for the buy-and-hold baseline only. */
  getTotalReturnCloses(symbols: string[], start: string, end: string): Promise<Record<string, TotalReturnClose[]>>;
  /** Forward and reverse splits with ex-date in [start, end]. */
  getSplits(symbols: string[], start: string, end: string): Promise<Record<string, SplitEvent[]>>;
}

/** First session Alpaca's SIP feed has daily bars for. */
export const SIP_HISTORY_START = "2016-01-04";
/** Default history start: everything the feed has (about 10 years + the 260-session warm-up). */
export const SWEEP_HISTORY_START = "2016-01-01";
/** Default one-day close-to-close move that counts as suspect. */
export const MAX_DAILY_MOVE = 0.4;

const PRICE_DP = 4;
const roundPrice = (x: number) => Math.round(x * 10 ** PRICE_DP) / 10 ** PRICE_DP;

// --- Alpaca → SweepBar ---------------------------------------------------------------------------

/**
 * Alpaca daily bars → SweepBars: the timestamp (midnight ET, in UTC) becomes the ET session
 * date; bars after `lastSession` (a live, partial bar) and duplicates are dropped; prices are
 * rounded to 4 decimals and volume to whole shares; the result is ascending.
 */
export function mapAlpacaBars(raw: AlpacaBar[], lastSession: string): SweepBar[] {
  const byDate = new Map<string, SweepBar>();
  for (const b of raw) {
    const date = easternDate(b.t);
    if (date > lastSession) continue;
    byDate.set(date, {
      date,
      open: roundPrice(b.o),
      high: roundPrice(b.h),
      low: roundPrice(b.l),
      close: roundPrice(b.c),
      volume: Math.round(b.v),
    });
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * The `end` query value for Alpaca. A past date is sent as is (Alpaca treats it as inclusive).
 * For today or later, send "now minus 16 minutes": the free plan refuses SIP data newer than 15
 * minutes, and the completed-session filter drops today's bar unless its session is final.
 */
export function alpacaEndParam(end: string, now: Date): string {
  const today = easternParts(now).date;
  if (end < today) return end;
  return new Date(now.getTime() - 16 * 60_000).toISOString();
}

// --- Alpaca provider -----------------------------------------------------------------------------

export interface AlpacaProviderOptions {
  /** Default "sip" (consolidated volume). "iex" has no daily history before 2020. */
  feed?: "sip" | "iex";
  now?: () => Date;
  /** Symbols per multi-symbol request. ~2,750 bars each → ~3 pages of 10,000 per chunk. */
  chunkSize?: number;
  /** Chunks in flight at once (Alpaca free plan: 200 requests/minute). */
  concurrency?: number;
  bufferMin?: number;
}

/** Runs `fn` over `items` with at most `limit` calls in flight; results keep input order. */
export async function mapWithLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const DATA_BASE_URL = () => process.env.ALPACA_DATA_BASE_URL?.trim() || "https://data.alpaca.markets";

export function createAlpacaProvider(opts: AlpacaProviderOptions = {}): DailyBarProvider {
  const feed = opts.feed ?? "sip";
  const now = opts.now ?? (() => new Date());
  const chunkSize = opts.chunkSize ?? 8;
  const concurrency = opts.concurrency ?? 6;
  const bufferMin = opts.bufferMin ?? DEFAULT_BUFFER_MIN;

  async function fetchRaw(
    symbols: string[],
    start: string,
    end: string,
    adjustment: "split" | "all"
  ): Promise<{ raw: Record<string, AlpacaBar[]>; last: string }> {
    const at = now();
    const last = lastCompletedSession(at, bufferMin);
    const until = end < last ? end : last;
    const raw: Record<string, AlpacaBar[]> = {};
    if (start > until) return { raw, last: until };
    await mapWithLimit(chunk(symbols, chunkSize), concurrency, async (group) => {
      const got = await alpacaGetMultiBars(
        group,
        { timeframe: "1Day", start, end: alpacaEndParam(until, at), adjustment, limit: 10_000 },
        { feed, maxPages: 200 }
      );
      Object.assign(raw, got);
    });
    return { raw, last: until };
  }

  const getDailyBarsMany = async (symbols: string[], start: string, end: string) => {
    const { raw, last } = await fetchRaw(symbols, start, end, "split");
    const out: Record<string, SweepBar[]> = {};
    for (const s of symbols) out[s] = mapAlpacaBars(raw[s] ?? [], last).filter((b) => b.date >= start);
    return out;
  };

  return {
    name: "alpaca",
    feed,
    getDailyBarsMany,
    getDailyBars: async (symbol, start, end) => (await getDailyBarsMany([symbol], start, end))[symbol] ?? [],
    getTotalReturnCloses: async (symbols, start, end) => {
      const { raw, last } = await fetchRaw(symbols, start, end, "all");
      const out: Record<string, TotalReturnClose[]> = {};
      for (const s of symbols) {
        out[s] = mapAlpacaBars(raw[s] ?? [], last)
          .filter((b) => b.date >= start)
          .map((b) => ({ date: b.date, close: b.close }));
      }
      return out;
    },
    getSplits: (symbols, start, end) => alpacaGetSplits(symbols, start, end),
  };
}

interface AlpacaSplitRow {
  symbol: string;
  ex_date: string;
  new_rate: number;
  old_rate: number;
}

/** Forward and reverse splits from Alpaca's corporate-actions endpoint, by symbol. */
export async function alpacaGetSplits(symbols: string[], start: string, end: string): Promise<Record<string, SplitEvent[]>> {
  const creds = getAlpacaCreds();
  if (!creds) throw new AlpacaError("ALPACA_API_KEY/ALPACA_SECRET_KEY are not configured on the server.");
  const out: Record<string, SplitEvent[]> = Object.fromEntries(symbols.map((s) => [s, []]));
  for (const group of chunk(symbols, 50)) {
    const qs = new URLSearchParams({
      symbols: group.join(","),
      types: "forward_split,reverse_split",
      start,
      end,
      limit: "1000",
    });
    let pageToken: string | undefined;
    for (let page = 0; page < 20; page++) {
      if (pageToken) qs.set("page_token", pageToken);
      const res = await fetch(`${DATA_BASE_URL()}/v1/corporate-actions?${qs.toString()}`, {
        headers: { "APCA-API-KEY-ID": creds.key, "APCA-API-SECRET-KEY": creds.secret },
        cache: "no-store",
      });
      if (!res.ok) throw new AlpacaError(`Alpaca corporate-actions request failed (${res.status})`, res.status);
      const data = (await res.json()) as {
        corporate_actions?: { forward_splits?: AlpacaSplitRow[]; reverse_splits?: AlpacaSplitRow[] };
        next_page_token?: string | null;
      };
      const ca = data.corporate_actions ?? {};
      for (const row of [...(ca.forward_splits ?? []), ...(ca.reverse_splits ?? [])]) {
        if (!(row.symbol in out) || !(row.old_rate > 0) || !(row.new_rate > 0)) continue;
        out[row.symbol].push({ date: row.ex_date, ratio: row.new_rate / row.old_rate });
      }
      pageToken = data.next_page_token ?? undefined;
      if (!pageToken) break;
    }
  }
  for (const list of Object.values(out)) list.sort((a, b) => (a.date < b.date ? -1 : 1));
  return out;
}

// --- Data checks ---------------------------------------------------------------------------------

export interface CheckOptions {
  /** Splits for this symbol; a big move on a split's ex-date is explained. */
  splits?: SplitEvent[];
  /** The last session the data should reach (normally lastCompletedSession). */
  expectedEnd?: string;
  /** Close-to-close move that needs an explanation. Default 0.4 (40%). */
  maxMove?: number;
  /**
   * A problem inside the last `recentSessions` bars marks the symbol DATA_ERROR. An older
   * problem cuts the history instead: it then starts after the last bad bar, with a note.
   * Default 260 (the warm-up the rules need before today's scan).
   */
  recentSessions?: number;
}

/** Sessions after a listing in which big moves are price discovery, not data errors. */
const LISTING_SESSIONS = 5;

/** Volume a confirmed big move needs, as a multiple of its 20-session average. */
const MOVE_RVOL_HELD = 1.2;
const MOVE_RVOL_LATEST = 2;

/**
 * Is a big close-to-close move at `i` real? Real moves come on heavy volume and hold: volume is
 * at least 1.2× its 20-session average and the next close keeps at least half of the move. For
 * the latest bar there is no next close yet, so it needs at least 2× average volume. The price
 * must at most triple or fall to no less than a fifth (a larger jump is a symbol reuse, e.g. a
 * bankrupt equity replaced by new shares). The first sessions after a listing are exempt.
 */
function moveIsConfirmed(bars: SweepBar[], i: number): boolean {
  const prev = bars[i - 1].close;
  const cur = bars[i].close;
  const ratio = cur / prev;
  if (ratio > 3 || ratio < 0.2) return false;
  if (i < LISTING_SESSIONS) return true;
  const window = bars.slice(Math.max(0, i - 20), i);
  const avg = window.reduce((s, b) => s + b.volume, 0) / window.length;
  const rvol = avg > 0 ? bars[i].volume / avg : Number.POSITIVE_INFINITY;
  const next = bars[i + 1];
  if (!next) return rvol >= MOVE_RVOL_LATEST;
  return rvol >= MOVE_RVOL_HELD && (next.close - prev) / (cur - prev) >= 0.5;
}

const signedPct = (move: number) => `${move > 0 ? "+" : ""}${Math.round(move * 100)}%`;

/**
 * The spec's per-symbol checks. Not ok → one short, plain-English reason, and the symbol is
 * marked DATA_ERROR. Ok → the bars to use (possibly cut, see `recentSessions`) and notes.
 *
 * - No missing sessions: every NYSE trading day from the first bar to `expectedEnd` (or the
 *   last bar) has a bar. A later first bar (a newer listing) is fine. No bar on a closed day.
 * - high ≥ max(open, close), low ≤ min(open, close), volume > 0, prices finite and > 0.
 * - No flat bar (high = low) and no bar that repeats the day before's OHLC. Alpaca fills
 *   halted or untraded days with such filler; ATR is ~0 there. Anywhere in the history: an
 *   old one cuts the history after it, so what is kept is clean and continuous.
 * - No close-to-close move over `maxMove` unless a split on that date explains it or price
 *   and volume confirm it (see moveIsConfirmed).
 */
export function checkBars(bars: SweepBar[], opts: CheckOptions = {}): DataCheckResult {
  const maxMove = opts.maxMove ?? MAX_DAILY_MOVE;
  const recent = opts.recentSessions ?? 260;
  const splitNotes: { date: string; text: string }[] = [];
  if (bars.length === 0) return { ok: false, reason: "No price data." };

  for (let i = 1; i < bars.length; i++) {
    if (bars[i].date <= bars[i - 1].date) return { ok: false, reason: `Bars are out of order at ${bars[i].date}.` };
  }

  const splitDates = new Set((opts.splits ?? []).map((s) => s.date));
  const recentFrom = bars.length - recent;
  let startAt = 0;
  let cutReason = "";

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    let problem: string | null = null;
    let restartAt = i + 1; // where clean history could resume after this problem
    if (!isTradingDay(b.date)) {
      problem = `Bar on a closed day: ${b.date} (${holidayName(b.date) ?? "a weekend"}).`;
    } else if (![b.open, b.high, b.low, b.close].every((p) => Number.isFinite(p) && p > 0)) {
      problem = `The price on ${b.date} is not valid.`;
    } else if (b.high + 1e-6 < Math.max(b.open, b.close)) {
      // 1e-6 absorbs rounding to 4 decimals; a real violation is far larger.
      problem = `High is below open or close on ${b.date}.`;
    } else if (b.low - 1e-6 > Math.min(b.open, b.close)) {
      problem = `Low is above open or close on ${b.date}.`;
    } else if (!(Number.isFinite(b.volume) && b.volume > 0)) {
      problem = `Volume is zero on ${b.date}.`;
    } else if (b.high === b.low) {
      // Filler or untraded day (halt, shell, thin OTC): no range, so ATR collapses to ~0.
      problem = `The high and the low are the same on ${b.date}.`;
    } else if (
      i > 0 &&
      b.open === bars[i - 1].open &&
      b.high === bars[i - 1].high &&
      b.low === bars[i - 1].low &&
      b.close === bars[i - 1].close
    ) {
      problem = `The bar on ${b.date} has the same prices as the day before.`;
    } else if (i > 0) {
      const gap = tradingDaysBetween(bars[i - 1].date, b.date).filter((d) => d > bars[i - 1].date && d < b.date);
      if (gap.length > 0) {
        const more = gap.length > 1 ? ` and ${gap.length - 1} more` : "";
        problem = `Missing session ${gap[0]}${more}.`;
        restartAt = i;
      } else {
        const move = b.close / bars[i - 1].close - 1;
        if (Math.abs(move) > maxMove) {
          if (splitDates.has(b.date)) splitNotes.push({ date: b.date, text: `${signedPct(move)} on ${b.date} is explained by a split.` });
          else if (!moveIsConfirmed(bars, i)) {
            problem = `The price moved ${signedPct(move)} on ${b.date}, and there was no split.`;
            restartAt = i;
          }
        }
      }
    }
    if (!problem) continue;
    if (i >= recentFrom) return { ok: false, reason: problem };
    if (restartAt >= startAt) {
      startAt = restartAt;
      cutReason = problem;
    }
  }

  const last = bars[bars.length - 1].date;
  if (opts.expectedEnd && opts.expectedEnd > last) {
    const missing = tradingDaysBetween(last, opts.expectedEnd).filter((d) => d > last);
    if (missing.length > 0) {
      const more = missing.length > 1 ? ` and ${missing.length - 1} more` : "";
      return { ok: false, reason: `Missing session ${missing[0]}${more}.` };
    }
  }

  const kept = startAt === 0 ? bars : bars.slice(startAt);
  const notes = splitNotes.filter((n) => n.date > kept[0].date).map((n) => n.text);
  if (startAt > 0) notes.unshift(`The history starts on ${kept[0].date}. The tab does not use older bars. The last problem: ${cutReason}`);
  return { ok: true, bars: kept, notes };
}

// --- Compact cache encoding ----------------------------------------------------------------------

/** Column arrays; dates as day gaps from `d0`. ~40 bytes per bar in JSON. */
export interface PackedBars {
  v: 1;
  d0: string;
  dd: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  vol: number[];
}

const dayNumber = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000;
const fromDayNumber = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

export function packBars(bars: SweepBar[]): PackedBars {
  const p: PackedBars = { v: 1, d0: bars[0]?.date ?? "", dd: [], o: [], h: [], l: [], c: [], vol: [] };
  let prev = bars.length ? dayNumber(bars[0].date) : 0;
  for (const b of bars) {
    const n = dayNumber(b.date);
    p.dd.push(n - prev);
    prev = n;
    p.o.push(roundPrice(b.open));
    p.h.push(roundPrice(b.high));
    p.l.push(roundPrice(b.low));
    p.c.push(roundPrice(b.close));
    p.vol.push(Math.round(b.volume));
  }
  return p;
}

export function unpackBars(p: PackedBars): SweepBar[] {
  const out: SweepBar[] = [];
  if (!p.d0) return out;
  let n = dayNumber(p.d0);
  for (let i = 0; i < p.dd.length; i++) {
    n += p.dd[i];
    out.push({ date: fromDayNumber(n), open: p.o[i], high: p.h[i], low: p.l[i], close: p.c[i], volume: p.vol[i] });
  }
  return out;
}

// --- Cached loading for the universe ---------------------------------------------------------------

type GetOrLoad = <T>(key: string, ttlMs: number, loader: () => Promise<T>, opts?: GetOrLoadOptions<T>) => Promise<CacheResult<T>>;

export interface LoadOptions {
  provider?: DailyBarProvider;
  now?: () => Date;
  start?: string;
  /** Defaults to the app-wide shared cache (L1 + KV). */
  getOrLoad?: GetOrLoad;
  /** Symbols per provider call when several cache misses are batched together. */
  batchSize?: number;
  /**
   * Share cached bars across server instances through the KV. Default: only when Upstash is
   * configured. The local file KV rewrites one JSON file (users, sessions) on every write, so
   * ~100 KB per symbol stays in this process there, like the Movers bar cache.
   */
  kv?: boolean;
}

const kvByDefault = () => upstashEnv() !== null;

export interface SymbolBars {
  symbol: string;
  /** The completed session the data is current to. */
  asOfSession: string;
  /** Empty when the check failed. */
  bars: SweepBar[];
  check: { ok: true; notes: string[] } | { ok: false; reason: string };
  /** True when the provider call for this symbol failed (an outage, not bad data). Nothing is cached for it. */
  loadFailed?: boolean;
}

/** DATA_ERROR reason for a symbol whose provider batch failed. */
export const LOAD_FAILED_REASON = "The price data did not load. Try again later.";

export const BARS_CACHE_PREFIX = "sweep:bars:v2";
export const TR_CACHE_PREFIX = "sweep:tr:v1";
export const SPLITS_CACHE_PREFIX = "sweep:splits:v1";

/** Cache lifetime: until the next session becomes final, plus a small margin. */
function ttlUntilNextSession(at: Date): number {
  return Math.max(60_000, nextSessionCompletion(at).getTime() - at.getTime() + 10 * 60_000);
}

/**
 * Collects concurrent single-symbol cache misses into multi-symbol provider calls (each
 * sharedCache loader asks for one symbol; the batcher waits a few ms for the others).
 */
function createBatcher<T>(fetchMany: (symbols: string[]) => Promise<Record<string, T>>, batchSize: number, waitMs = 15) {
  let queue: { symbol: string; resolve: (v: T) => void; reject: (e: unknown) => void }[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const batch = queue;
    queue = [];
    if (batch.length === 0) return;
    fetchMany(batch.map((q) => q.symbol)).then(
      (got) => batch.forEach((q) => q.resolve(got[q.symbol])),
      (err) => batch.forEach((q) => q.reject(err))
    );
  };
  return (symbol: string) =>
    new Promise<T>((resolve, reject) => {
      queue.push({ symbol, resolve, reject });
      if (queue.length >= batchSize) flush();
      else timer ??= setTimeout(flush, waitMs);
    });
}

/** Splits for the whole request, cached per session (one corporate-actions call set per day). */
async function loadSplits(
  symbols: string[],
  session: string,
  opts: Required<Pick<LoadOptions, "provider" | "getOrLoad" | "start">>,
  ttl: number,
  kv: boolean
) {
  const key = `${SPLITS_CACHE_PREFIX}:${session}:${opts.start}:${hashSymbols(symbols)}`;
  return (await opts.getOrLoad(key, ttl, () => opts.provider.getSplits(symbols, opts.start, session), { kv })).value;
}

function hashSymbols(symbols: string[]): string {
  let h = 2166136261;
  for (const ch of [...symbols].sort().join(",")) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h.toString(36);
}

/**
 * Split-adjusted, completed-session bars for every symbol, checked. One cache entry per symbol
 * per completed session; cache misses are fetched together. A symbol whose data fails the checks
 * comes back with `check.ok = false`. A failed provider batch marks only its symbols
 * (`loadFailed`, LOAD_FAILED_REASON; nothing cached, so the next call retries); when every symbol
 * fails to load, the first error is thrown.
 */
export async function loadSweepBars(symbols: string[], opts: LoadOptions = {}): Promise<Record<string, SymbolBars>> {
  const provider = opts.provider ?? createAlpacaProvider();
  const getOrLoad = opts.getOrLoad ?? (sharedGetOrLoad as GetOrLoad);
  const start = opts.start ?? SWEEP_HISTORY_START;
  const at = (opts.now ?? (() => new Date()))();
  const session = lastCompletedSession(at);
  const ttl = ttlUntilNextSession(at);
  const kv = opts.kv ?? kvByDefault();

  const fetchOne = createBatcher(
    async (batch: string[]) => {
      const got = await provider.getDailyBarsMany(batch, start, session);
      return Object.fromEntries(batch.map((s) => [s, packBars(got[s] ?? [])]));
    },
    opts.batchSize ?? 24
  );

  const errors: unknown[] = [];
  const [splits, packed] = await Promise.all([
    loadSplits(symbols, session, { provider, getOrLoad, start }, ttl, kv).catch(() => ({}) as Record<string, SplitEvent[]>),
    Promise.all(
      symbols.map((s) =>
        getOrLoad<PackedBars>(`${BARS_CACHE_PREFIX}:${s}:${session}:${start}`, ttl, () => fetchOne(s), { kv }).then(
          (r) => r.value,
          (err): PackedBars | null => {
            errors.push(err);
            return null;
          }
        )
      )
    ),
  ]);
  if (symbols.length > 0 && errors.length === symbols.length) throw errors[0];

  const out: Record<string, SymbolBars> = {};
  symbols.forEach((symbol, i) => {
    const p = packed[i];
    if (p === null) {
      out[symbol] = { symbol, asOfSession: session, bars: [], check: { ok: false, reason: LOAD_FAILED_REASON }, loadFailed: true };
      return;
    }
    const bars = unpackBars(p);
    const res = checkBars(bars, { splits: splits[symbol] ?? [], expectedEnd: session });
    out[symbol] = res.ok
      ? { symbol, asOfSession: session, bars: res.bars, check: { ok: true, notes: res.notes } }
      : { symbol, asOfSession: session, bars: [], check: { ok: false, reason: res.reason } };
  });
  return out;
}

/** Split-adjusted bars for one symbol, checked (cached like loadSweepBars). */
export async function loadSymbolBars(symbol: string, opts: LoadOptions = {}): Promise<SymbolBars> {
  return (await loadSweepBars([symbol], opts))[symbol];
}

/** Total-return closes (dividends included) for the buy-and-hold baseline, cached per session. */
export async function loadTotalReturnCloses(symbols: string[], opts: LoadOptions = {}): Promise<Record<string, TotalReturnClose[]>> {
  const provider = opts.provider ?? createAlpacaProvider();
  const getOrLoad = opts.getOrLoad ?? (sharedGetOrLoad as GetOrLoad);
  const start = opts.start ?? SWEEP_HISTORY_START;
  const at = (opts.now ?? (() => new Date()))();
  const session = lastCompletedSession(at);
  const ttl = ttlUntilNextSession(at);
  const kv = opts.kv ?? kvByDefault();
  type Packed = { d0: string; dd: number[]; c: number[] };
  const fetchOne = createBatcher(
    async (batch: string[]) => {
      const got = await provider.getTotalReturnCloses(batch, start, session);
      return Object.fromEntries(
        batch.map((s) => {
          const p = packBars((got[s] ?? []).map((r) => ({ date: r.date, open: 0, high: 0, low: 0, close: r.close, volume: 0 })));
          return [s, { d0: p.d0, dd: p.dd, c: p.c } as Packed];
        })
      );
    },
    opts.batchSize ?? 24
  );
  const packed = await Promise.all(
    symbols.map((s) => getOrLoad<Packed>(`${TR_CACHE_PREFIX}:${s}:${session}:${start}`, ttl, () => fetchOne(s), { kv }).then((r) => r.value))
  );
  const out: Record<string, TotalReturnClose[]> = {};
  symbols.forEach((s, i) => {
    const p = packed[i];
    out[s] = unpackBars({ v: 1, d0: p.d0, dd: p.dd, o: [], h: [], l: [], c: p.c, vol: [] }).map((b) => ({ date: b.date, close: b.close }));
  });
  return out;
}
