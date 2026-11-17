// Live market readings for the Day-Trade Desk page (research/.../NVDA Day-Trade Desk.html).
// Every number the desk used to ask the user to type is derived here from real feeds:
//   Alpaca market data (latest trade/quote, 1-min / 5-min / daily bars)  -> prices, VWAP, opening range,
//     relative volume, ATR, SMA, RSI(2), all-time-high close, noise-band sigma ...
//   Finnhub (company news, earnings calendar, quote fallback)             -> catalyst, next earnings.
// Formulas follow each strategy's published convention; see the comments beside each reading.

import { alpacaDataFeed, alpacaGetBars, getAlpacaCreds, AlpacaError, type AlpacaBar } from "@/lib/alpaca";
import { atr as atrFn, rsi as rsiFn, sma as smaFn } from "@/lib/indicators";
import { cacheGet, cacheSet, finnhubGet, getFinnhubKey } from "@/lib/finnhub";
import { fetchTrustedCompanyNews } from "@/lib/companyNews";
import { fetchEarnings } from "@/lib/serverEarnings";
import { publicErrorMessage } from "@/lib/safeError";

const BASE_URL = process.env.ALPACA_DATA_BASE_URL?.trim() || "https://data.alpaca.markets";
const OPEN_MIN = 570; // 09:30 ET
const CLOSE_MIN = 960; // 16:00 ET

const NaNv = Number.NaN;
type Num = number; // NaN is serialised to null by the route

const ET_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function et(ms: number): { ymd: string; min: number } {
  const p: Record<string, string> = {};
  for (const part of ET_FMT.formatToParts(new Date(ms))) p[part.type] = part.value;
  return { ymd: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

interface B extends AlpacaBar {
  ms: number;
  ymd: string;
  min: number;
}
const decorate = (bars: AlpacaBar[]): B[] =>
  bars.map((b) => {
    const ms = Date.parse(b.t);
    return { ...b, ms, ...et(ms) };
  });

const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaNv);
const stdev = (a: number[]) => {
  if (a.length < 2) return NaNv;
  const m = avg(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};
const r2 = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : NaNv);
const r4 = (v: number) => (Number.isFinite(v) ? Math.round(v * 10000) / 10000 : NaNv);

interface Snapshot {
  latestTrade?: { p: number; t: string };
  latestQuote?: { ap: number; bp: number; t: string };
  minuteBar?: AlpacaBar;
}

async function alpacaSnapshot(symbol: string): Promise<Snapshot> {
  const creds = getAlpacaCreds();
  if (!creds) throw new AlpacaError("ALPACA_API_KEY/ALPACA_SECRET_KEY are not configured on the server.");
  const res = await fetch(`${BASE_URL}/v2/stocks/${encodeURIComponent(symbol)}/snapshot?feed=${alpacaDataFeed()}`, {
    headers: { "APCA-API-KEY-ID": creds.key, "APCA-API-SECRET-KEY": creds.secret },
    cache: "no-store",
  });
  if (!res.ok) throw new AlpacaError(`Alpaca snapshot failed (${res.status}) for ${symbol}`, res.status);
  return (await res.json()) as Snapshot;
}

/** Daily bars from the consolidated tape (SIP). Alpaca's free plan allows SIP data older than 15 minutes,
 * so completed daily bars carry the official close and FULL-market volume; IEX-only daily bars carry ~2-3%
 * of the volume, which made every "average volume" liquidity gate fail. Falls back to the live feed. */
async function dailyBars(symbol: string): Promise<{ bars: AlpacaBar[]; sip: boolean }> {
  const creds = getAlpacaCreds();
  const start = "2016-01-01T00:00:00Z";
  if (creds) {
    try {
      const out: AlpacaBar[] = [];
      let token: string | undefined;
      for (let page = 0; page < 5; page++) {
        const qs = new URLSearchParams({
          timeframe: "1Day", start, end: new Date(Date.now() - 16 * 60_000).toISOString(),
          limit: "10000", adjustment: "split", feed: "sip",
        });
        if (token) qs.set("page_token", token);
        const res = await fetch(`${BASE_URL}/v2/stocks/${encodeURIComponent(symbol)}/bars?${qs}`, {
          headers: { "APCA-API-KEY-ID": creds.key, "APCA-API-SECRET-KEY": creds.secret }, cache: "no-store",
        });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { bars?: AlpacaBar[]; next_page_token?: string | null };
        out.push(...(data.bars ?? []));
        token = data.next_page_token ?? undefined;
        if (!token) break;
      }
      if (out.length) return { bars: out, sip: true };
    } catch { /* fall through to the live feed */ }
  }
  return { bars: await alpacaGetBars(symbol, { timeframe: "1Day", start, limit: 10000, adjustment: "split" }), sip: false };
}

async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cacheGet<T>(key);
  if (hit !== undefined) return hit;
  const v = await load();
  cacheSet(key, v, ttlMs);
  return v;
}

export interface DeskReadings {
  symbol: string;
  asOf: number; // epoch ms
  feed: "iex" | "sip";
  session: { date: string; complete: boolean; marketOpen: boolean; label: string };
  /** Shared "Market readings" — keys match the desk page's MF field keys. null = not computable right now. */
  m: Record<string, number | string | boolean | null>;
  /** Per-strategy inputs, keyed by strategy id then param key. null/"" = not computable right now. */
  p: Record<string, Record<string, number | string | null>>;
  strip: {
    priorClose: number | null;
    priorCloseDate: string | null;
    price: number | null;
    changePct: number | null;
    catalyst: { headline: string; source: string; url: string; datetime: number } | null;
    newsCount: number;
    nextEarnings: string | null;
  };
  /** Which provider produced which reading, for the LIVE flag tooltip. */
  src: Record<string, string>;
  warnings: string[];
}

const nul = (v: number) => (Number.isFinite(v) ? v : null);

/** `lite` (used by the page's all-symbols scanner) skips the snapshot, earnings and quote-fallback calls so a
 * warm scan costs one Alpaca request per symbol; price is then the latest 1-minute bar close. */
export async function buildDeskReadings(symbol: string, opts: { lite?: boolean } = {}): Promise<DeskReadings> {
  const lite = !!opts.lite;
  const warnings: string[] = [];
  const feed = alpacaDataFeed();
  const now = Date.now();
  const nowEt = et(now);

  const [snap, daily, hist5, min1, news, earnings] = await Promise.all([
    lite ? Promise.resolve({} as Snapshot) : alpacaSnapshot(symbol),
    cached(`desk:daily2:${symbol}`, 30 * 60_000, () => dailyBars(symbol)),
    cached(`desk:5m:${symbol}`, 30 * 60_000, () =>
      alpacaGetBars(symbol, {
        timeframe: "5Min",
        start: new Date(now - 32 * 86400_000).toISOString(),
        limit: 10000,
        adjustment: "split",
      })
    ),
    alpacaGetBars(symbol, {
      timeframe: "1Min",
      start: new Date(now - 6 * 86400_000).toISOString(),
      limit: 10000,
      adjustment: "split",
    }),
    getFinnhubKey()
      ? fetchTrustedCompanyNews(symbol).catch((e) => {
          warnings.push("News unavailable: " + (publicErrorMessage(e, "error")));
          return null;
        })
      : Promise.resolve(null),
    getFinnhubKey() && !lite ? fetchEarnings(symbol).catch(() => null) : Promise.resolve(null),
  ]);

  const dBars = decorate(daily.bars);
  const dailySip = daily.sip;
  const m1 = decorate(min1);
  const m5 = decorate(hist5);
  if (!m1.length || !dBars.length) throw new AlpacaError(`No Alpaca bars returned for ${symbol} (unknown symbol or outside feed coverage).`);

  // ---- session: the latest day with any 1-minute bar (today once pre-market prints, else the last trading day)
  const sessionDate = m1[m1.length - 1].ymd;
  const sessMin = m1.filter((b) => b.ymd === sessionDate);
  const reg = sessMin.filter((b) => b.min >= OPEN_MIN && b.min < CLOSE_MIN);
  const pre = sessMin.filter((b) => b.min < OPEN_MIN);
  const isToday = sessionDate === nowEt.ymd;
  const complete = !isToday || nowEt.min >= CLOSE_MIN;
  const marketOpen = isToday && nowEt.min >= OPEN_MIN && nowEt.min < CLOSE_MIN;
  const label = marketOpen ? "Market open" : isToday && nowEt.min < OPEN_MIN ? "Pre-market" : isToday ? "After hours" : "Market closed";

  // ---- prices
  const trade = snap.latestTrade?.p;
  const lastBar = m1[m1.length - 1];
  let price = Number.isFinite(trade as number) && (trade as number) > 0 ? (trade as number) : lastBar.c;
  let priceSrc = "Alpaca latest trade";
  const fhQuote =
    !(price > 0) && getFinnhubKey()
      ? await finnhubGet<{ c?: number; pc?: number }>("/quote", { symbol }).catch(() => null)
      : null;
  if (!(price > 0) && fhQuote?.c) {
    price = fhQuote.c;
    priceSrc = "Finnhub quote";
  }
  const lastRegMin = reg.length ? reg[reg.length - 1].min : -1;
  // Outside regular hours, report the last regular-session 1-min close rather than an extended-hours print.
  const last1m = marketOpen || !reg.length ? (nul(lastBar.c) ?? price) : reg[reg.length - 1].c;

  // ---- completed daily history (strictly before the session day; add the session once it is over)
  const doneDaily = dBars.filter((b) => b.ymd < sessionDate);
  const priorClose = doneDaily.length ? doneDaily[doneDaily.length - 1].c : NaNv;
  const sessionClose = complete && reg.length ? reg[reg.length - 1].c : price;
  const closesBefore = doneDaily.map((b) => b.c);
  const series = [...closesBefore, sessionClose]; // today's (provisional or final) close last

  // ---- opening range / session stats
  const orBars = reg.filter((b) => b.min >= OPEN_MIN && b.min < OPEN_MIN + 5);
  const orReady = lastRegMin >= OPEN_MIN + 4 && orBars.length > 0;
  const orh = orReady ? Math.max(...orBars.map((b) => b.h)) : NaNv;
  const orl = orReady ? Math.min(...orBars.map((b) => b.l)) : NaNv;
  const c5 = orReady ? (orBars.find((b) => b.min === OPEN_MIN + 4) ?? orBars[orBars.length - 1]).c : NaNv;
  const open = reg.length ? reg[0].o : NaNv;
  const pmh = pre.length ? Math.max(...pre.map((b) => b.h)) : NaNv;
  const vol = reg.reduce((s, b) => s + b.v, 0);
  const vwap = vol > 0 ? reg.reduce((s, b) => s + ((b.h + b.l + b.c) / 3) * b.v, 0) / vol : NaNv;
  const bid = snap.latestQuote?.bp ?? 0;
  const ask = snap.latestQuote?.ap ?? 0;
  // Quotes go stale/wide outside regular hours, so the spread is only reported while the market is open.
  // On the free IEX feed the quote is ONE exchange's book, not the NBBO — it routinely shows 10–50x the real
  // spread on liquid names (e.g. $0.93 on NVDA whose true spread is ~$0.01) and would fail every spread gate.
  // So the spread is only auto-filled on the SIP feed; otherwise the user types their broker's figure.
  const iexSpread = marketOpen && bid > 0 && ask > 0 && ask >= bid ? ask - bid : NaNv;
  const spread = feed === "sip" ? iexSpread : NaNv;

  // ---- history sessions (14 sessions before today's) from 5-min bars, regular hours only
  const histDays = new Map<string, B[]>();
  for (const b of m5) {
    if (b.ymd >= sessionDate || b.min < OPEN_MIN || b.min >= CLOSE_MIN) continue;
    (histDays.get(b.ymd) ?? histDays.set(b.ymd, []).get(b.ymd)!).push(b);
  }
  const hist = [...histDays.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([, bars]) => bars)
    .filter((bars) => bars.some((b) => b.min === OPEN_MIN))
    .slice(-14);

  // Opening relative volume (Zarattini/Barbon/Aziz): first-5-min volume / mean first-5-min volume, prior 14 days.
  const todayOpenVol = orBars.reduce((s, b) => s + b.v, 0);
  const histOpenVol = hist.map((bars) => bars.find((b) => b.min === OPEN_MIN)!.v).filter((v) => v > 0);
  const rv = orReady && histOpenVol.length >= 5 ? todayOpenVol / avg(histOpenVol) : NaNv;

  // Noise-band sigma (Zarattini/Aziz/Barbon 2024): mean |close at this time-of-day / open - 1| over 14 days.
  const slotStart = lastRegMin >= 0 ? Math.floor((lastRegMin + 1) / 5) * 5 - 5 : -1; // last fully-formed 5-min bar
  let sigma = NaNv;
  if (slotStart >= OPEN_MIN) {
    const moves = hist
      .map((bars) => {
        const o = bars.find((b) => b.min === OPEN_MIN)?.o;
        const c = bars.find((b) => b.min === slotStart)?.c;
        return o && c ? Math.abs(c / o - 1) : NaNv;
      })
      .filter(Number.isFinite);
    if (moves.length >= 5) sigma = avg(moves) * 100;
  }

  // 14-day daily volatility: sample stdev of daily close-to-close returns.
  const last15 = doneDaily.slice(-15);
  const rets = last15.slice(1).map((b, i) => b.c / last15[i].c - 1);
  const dvol = rets.length >= 10 ? stdev(rets) * 100 : NaNv;

  // ATR(14, Wilder) and 14-day average volume over completed sessions.
  const atr14 = atrFn(doneDaily, 14) ?? NaNv;
  const avgvol = avg(doneDaily.slice(-14).map((b) => b.v)) / 1e6;

  // Last-half-hour momentum prices (open of the 10:00 / 15:00 / 15:30 one-minute bars).
  const at = (mm: number) => reg.find((b) => b.min === mm)?.o ?? NaNv;
  const p10 = at(600);
  const p1500 = at(900);
  const p1530 = at(930);

  // Connors RSI(2), SMA200 / SMA5 (include today's provisional close), prior all-time-high close.
  const rsi2 = rsiFn(series, 2) ?? NaNv;
  const sma200 = smaFn(series, 200) ?? NaNv;
  const sma5 = smaFn(series, 5) ?? NaNv;
  const ath = closesBefore.length ? Math.max(...closesBefore) : NaNv;
  if (!Number.isFinite(sma200)) warnings.push("Fewer than 200 daily bars available — SMA200 not computed.");
  if (feed === "iex")
    warnings.push(
      dailySip
        ? "Intraday readings (price, VWAP, opening range, relative volume) come from the real-time IEX feed; relative volume is an IEX-to-IEX ratio. Daily readings (prior close, ATR, average volume, SMA, RSI, all-time high) come from the consolidated tape. The bid-ask spread is not available on the free feed."
        : "Alpaca IEX feed only: average volume covers the IEX exchange (~2–3% of the consolidated tape), so the average-volume gate is unreliable."
    );

  // ---- news / catalyst / earnings
  // Since the prior day's close: ~16:00 ET of the previous day, using the real ET offset (handles DST).
  const midnightUtc = Date.parse(`${sessionDate}T00:00:00Z`);
  const etOffsetMin = (() => { const e = et(midnightUtc + 12 * 3600_000); return (e.min - 12 * 60); })(); // 12:00Z → ET clock shows 07:00/08:00
  const cutoff = (midnightUtc - etOffsetMin * 60_000) / 1000 - 8 * 3600;
  const recent = (news?.articles ?? []).filter((a) => a.datetime >= cutoff);
  const top = recent[0] ?? null;
  const nextE = earnings && "next" in earnings ? earnings.next : null;

  const src: Record<string, string> = {};
  const A = `Alpaca ${feed.toUpperCase()}`;
  for (const k of ["last1m", "vwap", "open", "orh", "orl", "c5", "pmh", "rv", "atr", "avgvol", "pclose", "spread"]) src[k] = A;
  if (dailySip) for (const k of ["atr", "avgvol", "pclose"]) src[k] = "Alpaca SIP consolidated daily bars";
  src.price = priceSrc;
  src.time = "Server clock, US Eastern";
  if (feed === "iex")
    src.spread_none = `Not auto-filled: the free Alpaca feed only shows the IEX exchange's own quote${Number.isFinite(iexSpread) ? ` ($${iexSpread.toFixed(2)} right now)` : ""}, not the real market spread. Type your broker's bid-ask spread.`;
  src.news ="Finnhub company news (trusted sources, since the prior close)";

  const sigmaR = r4(sigma);
  return {
    symbol,
    asOf: now,
    feed,
    session: { date: sessionDate, complete, marketOpen, label },
    m: {
      sym: symbol,
      time: `${String(Math.floor(nowEt.min / 60)).padStart(2, "0")}:${String(nowEt.min % 60).padStart(2, "0")}`,
      price: nul(r2(price)),
      last1m: nul(r2(last1m)),
      vwap: nul(r2(vwap)),
      open: nul(r2(open)),
      pclose: nul(r2(priorClose)),
      orh: nul(r2(orh)),
      orl: nul(r2(orl)),
      c5: nul(r2(c5)),
      pmh: nul(r2(pmh)),
      spread: nul(r2(spread)),
      rv: nul(Math.round(rv * 100) / 100),
      atr: nul(r2(atr14)),
      avgvol: nul(Math.round(avgvol * 100) / 100),
      news: news ? recent.length > 0 : null,
    },
    p: {
      "noise-band": { sigma: nul(r2(sigmaR)), dvol: nul(r2(dvol)) },
      "last-half-hour": { p10: nul(r2(p10)), p1500: nul(r2(p1500)), p1530: nul(r2(p1530)) },
      rsi2: { close: nul(r2(sessionClose)), sma200: nul(r2(sma200)), sma5: nul(r2(sma5)), rsi2: nul(Math.round(rsi2 * 10) / 10) },
      "trend-ath": { close: nul(r2(sessionClose)), ath: nul(r2(ath)) },
    },
    strip: {
      priorClose: nul(r2(priorClose)),
      priorCloseDate: doneDaily.length ? doneDaily[doneDaily.length - 1].ymd : null,
      price: nul(r2(price)),
      changePct: Number.isFinite(priorClose) && priorClose > 0 ? r4((price / priorClose - 1) * 100) : null,
      catalyst: top ? { headline: top.headline, source: top.source, url: top.url, datetime: top.datetime } : null,
      newsCount: recent.length,
      nextEarnings: nextE?.date ?? null,
    },
    src,
    warnings,
  };
}

export type { Num };
