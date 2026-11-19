"use client";

import { useMemo, useState } from "react";
import { nodeById } from "@/data/industry-map";
import { allTickerRows } from "@/data/tickers";
import type { QuoteMap } from "@/hooks/useQuotes";
import { useNowTick } from "@/hooks/useNowTick";
import { useEntryRanges } from "@/hooks/useEntryRanges";
import { useBalanceScreen } from "@/hooks/useBalanceScreen";
import type { ScreenEntry } from "@/app/api/balance-screen/route";
import { TIER_ORDER, type Tier } from "@/lib/balanceScreen/compute";
import { HEALTH_TIES, HEALTH_TIES_ASSESSED, HEALTH_TIES_AS_OF, HEALTH_TIE_LABEL, type HealthTieLevel } from "@/data/healthTies";
import { EntryRangeCell } from "./EntryRangeCell";
import { useHasTab, useIsAdmin } from "./SessionProvider";
import type { FundamentalRange } from "@/lib/evaluation/entryRange";
import type { TechnicalRange } from "@/lib/evaluation/technicalRange";
import {
  changeDirection,
  formatChangePercent,
  formatPollLabel,
  formatPrice,
  formatRelativeTime,
  formatTimestamp,
} from "@/lib/format";

type SortKey = "name" | "layer" | "profile" | "ticker" | "price" | "chgPct" | "range" | "fundEntry" | "techEntry" | "asOf";

// How today's day-low (falling back to current price before the first low is known) compares
// to a computed entry range — purely a reference, not a buy signal.
type EntryTouchStatus = "below" | "touched" | "above" | null;

function entryTouchStatus(dayLow: number | undefined, priceLow: number, priceHigh: number): EntryTouchStatus {
  if (typeof dayLow !== "number") return null;
  if (dayLow < priceLow) return "below";
  if (dayLow <= priceHigh) return "touched";
  return "above";
}

const ALL_CATEGORIES = "All";
const ALL = "All";
type HealthFilter = typeof ALL | HealthTieLevel | "none" | "unassessed";

const TIER_HELP: Record<Tier, string> = {
  "Durable earner": "Positive free cash flow in every recent year, worst year at least 5% margin, comfortable interest cover and debt load",
  "Earner · mixed record": "Positive free cash flow now, but a weak year or a failed balance-sheet test in the record",
  "Earner · peak-cycle risk": "Free cash flow margin today is over 1.5x its own multi-year median, so earnings may be near a cyclical or one-off peak",
  "Earner · short history": "Positive free cash flow, but under 3 fiscal years of filings to judge it",
  "Earner · leveraged": "Positive free cash flow, but interest cover under 8x or net debt over 1.5x operating cash flow",
  Stretched: "Free cash flow near zero or under 5% of revenue: capex absorbs almost all operating cash",
  "Borrower · debt-funded": "Negative free cash flow with positive operating cash flow and profits: the buildout leans on outside money",
  "Borrower · pre-profit": "Negative free cash flow with no operating cash flow or a net loss",
  Special: "Bank, asset manager, REIT or regulated utility: free cash flow does not measure these the same way",
  "Not screened": "No usable US-GAAP filings (foreign filer, new listing, or no data)",
};

const money = (x: number | null | undefined) =>
  x == null ? "n/a" : (x < 0 ? "-" : "") + "$" + (Math.abs(x) / 1e9).toFixed(Math.abs(x) >= 1e10 ? 0 : 1) + "B";
const pct = (x: number | null | undefined) => (x == null ? "n/a" : (x * 100).toFixed(0) + "%");

/** Plain-text tooltip for the Profile column (a native title, so it works on every row cheaply). */
function profileTitle(e: ScreenEntry | undefined): string {
  if (!e) return "Computing from SEC filings…";
  if (e.status === "special") return TIER_HELP.Special + ".";
  if (e.status === "unavailable") return TIER_HELP["Not screened"] + ". " + e.reason;
  const r = e.result;
  const netDebt =
    r.netDebt == null
      ? "n/a"
      : r.netDebt <= 0
        ? "none (net cash)"
        : money(r.netDebt) + " (" + (r.netDebtToOcf?.toFixed(1) ?? "n/a") + "x operating cash flow)";
  const lines = [
    e.tier + " (grade " + r.grade + "): " + TIER_HELP[e.tier],
    "Trailing 12 months to " + r.periodEnd + (r.stale ? " (stale)" : "") + ": revenue " + money(r.revenue) + ", free cash flow " + money(r.fcf) + " (" + pct(r.fcfMargin) + " margin)" + (r.capexMissing ? ", no capex line found so overstated" : ""),
    "Net debt " + netDebt + (r.debtAssumedZero ? ", no debt found in filings" : "") + " · interest cover " + (r.interestCoverage == null ? "n/a" : r.interestCoverage.toFixed(1) + "x") + " · leases " + money(r.leaseLiabilities),
    r.yearsOfHistory >= 3
      ? "Fiscal-year free cash flow margin: worst " + pct(r.minMargin) + ", median " + pct(r.medianMargin) + " over " + r.yearsOfHistory + " years"
      : "Only " + r.yearsOfHistory + " fiscal year(s) of history",
    r.payoutExceedsFcf ? "Buybacks + dividends exceed free cash flow" : "",
    r.debtChange != null && r.debtChange !== 0 ? "Debt changed " + money(r.debtChange) + " over about two quarters (reason not verified)" : "",
    "From the " + e.source.form + " filed " + e.source.filingDate + "; refreshes when a new filing appears. The tier is an inference from these numbers, not the company's own statement.",
  ];
  return lines.filter(Boolean).join("\n");
}

function healthKind(symbol: string): HealthFilter {
  if (HEALTH_TIES[symbol]) return HEALTH_TIES[symbol].level;
  return HEALTH_TIES_ASSESSED.has(symbol) ? "none" : "unassessed";
}

/** Tooltip content for the fundamental cell: the full methodology breakdown. */
function fundamentalTip(range: FundamentalRange, symbol: string) {
  const b = range.breakdown;
  const lines = [
    `Entry band ${formatPrice(range.priceLow, symbol)}–${formatPrice(range.priceHigh, symbol)} — intrinsic value ${formatPrice(range.ivLow, symbol)}–${formatPrice(range.ivHigh, symbol)} after ${(range.marginOfSafety * 100).toFixed(0)}% margin of safety`,
    ...b.lines,
    ...range.mosReasons.map((r) => `Margin of safety: ${r}`),
    `News read: ${range.newsScore.toFixed(1)}/5 (${range.newsVerdict}) — bad news widens the required discount`,
  ];
  return {
    title: "Fundamental range — intrinsic value with margin of safety",
    lines,
    warnings: b.warnings,
    footer: `Methodology v2 (owner-earnings DCF + Greenwald EPV + earnings-yield anchor; no peer comps) · computed ${formatTimestamp(range.computedAt)} · cached 24h · a reference point, not a recommendation`,
  };
}

/** Tooltip content for the technical cell: the full methodology breakdown. */
function technicalTip(range: TechnicalRange, symbol: string) {
  const lines = [
    `Accumulation zone ${formatPrice(range.priceLow, symbol)}–${formatPrice(range.priceHigh, symbol)} (center ${formatPrice(range.referenceLevel, symbol)})`,
    ...range.lines,
  ];
  return {
    title: "Technical range — institutional accumulation zone",
    lines,
    warnings: range.warnings,
    footer: `Methodology v3 (range-distributed volume profile + swing lows + anchored VWAP, money-flow adjusted, ATR-sized) · recomputed live every refresh · up/down volume is a price×volume proxy, not true order-flow data · a reference point, not a recommendation`,
  };
}

export default function MarketsTable({
  quotes,
  pollMs,
  loading,
  lastUpdatedAt,
  onSelectNode,
  onOpenStock,
}: {
  quotes: QuoteMap;
  pollMs: number;
  loading: boolean;
  lastUpdatedAt: number | null;
  onSelectNode: (id: string) => void;
  onOpenStock: (symbol: string) => void;
}) {
  useNowTick(10_000); // keeps the "updated Xs/m ago" text below fresh
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "chgPct", dir: -1 });
  const [category, setCategory] = useState<string>(ALL_CATEGORIES);
  const [profile, setProfile] = useState<string>(ALL);
  const [health, setHealth] = useState<HealthFilter>(ALL);
  // The entry-range columns are served by /api/entry-range, which the server opens to holders
  // of the Markets tab (this table is its only caller).
  const showEntryRanges = useHasTab("markets");
  const canOpenMap = useHasTab("network");
  const isAdmin = useIsAdmin();
  const { data: entryRangeData } = useEntryRanges(showEntryRanges);
  // Cash-flow profile (earner / borrower tiers) from SEC filings; served by /api/balance-screen,
  // which the server also opens to holders of the Markets tab.
  const { data: screenData } = useBalanceScreen(showEntryRanges);

  const rows = useMemo(() => {
    return allTickerRows.map((r) => {
      const n = nodeById[r.nodeId];
      const q = r.isUS ? quotes[r.symbol] : undefined;
      const live = q && !("error" in q) ? q : undefined;
      const errored = !!q && "error" in q;
      const symbolRanges = entryRangeData?.entries[r.symbol];
      const fundEntry = symbolRanges?.fundamental;
      const fundRange = fundEntry?.status === "ready" ? fundEntry.range : null;
      const fundTouch = fundRange ? entryTouchStatus(live?.low ?? live?.price, fundRange.priceLow, fundRange.priceHigh) : null;
      const techEntry = symbolRanges?.technical;
      const techRange = techEntry?.status === "ready" ? techEntry.range : null;
      // "Touched" compares against the zone's confluence center (referenceLevel), not the
      // displayed priceHigh — priceHigh includes the ATR cushion above the center that, for a
      // low-volatility stock, regularly sits above the day's actual low, which would fire
      // "touched" on almost every row regardless of whether price action ever neared the
      // real accumulation zone.
      const techTouch = techRange ? entryTouchStatus(live?.low ?? live?.price, techRange.priceLow, techRange.referenceLevel) : null;
      const screenEntry = screenData?.entries[r.symbol.toUpperCase()];
      return {
        screenEntry,
        tier: (screenEntry?.tier ?? null) as Tier | null,
        health: healthKind(r.symbol.toUpperCase()),
        nodeId: r.nodeId,
        name: n?.name ?? r.nodeId,
        layer: n?.layer ?? "Other",
        symbol: r.symbol,
        exchange: r.exchange,
        isUS: r.isUS,
        note: r.note,
        errored,
        price: live?.price,
        changePercent: live?.changePercent,
        change: live?.change,
        low: live?.low,
        high: live?.high,
        timestamp: live?.timestamp,
        fundUnavailable: fundEntry?.status === "unavailable",
        fundRange,
        fundTouch,
        techUnavailable: techEntry?.status === "unavailable",
        techRange,
        techTouch,
      };
    });
  }, [quotes, entryRangeData, screenData]);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const r of rows) {
      if (!seen.has(r.layer)) {
        seen.add(r.layer);
        ordered.push(r.layer);
      }
    }
    return [ALL_CATEGORIES, ...ordered];
  }, [rows]);

  // Chips for the two extra filters only list values that exist, with counts over the whole table.
  const profileChips = useMemo(
    () => TIER_ORDER.map((t) => ({ t, n: rows.filter((r) => r.tier === t).length })).filter((c) => c.n > 0),
    [rows]
  );
  const healthChips = useMemo(() => {
    const order: HealthFilter[] = ["revenue", "business", "customer", "none", "unassessed"];
    return order.map((h) => ({ h, n: rows.filter((r) => r.health === h).length })).filter((c) => c.n > 0);
  }, [rows]);

  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (category === ALL_CATEGORIES || r.layer === category) &&
          (profile === ALL || r.tier === profile) &&
          (health === ALL || r.health === health)
      ),
    [rows, category, profile, health]
  );

  const sorted = useMemo(() => {
    const copy = filtered.slice();
    copy.sort((a, b) => {
      let av: string | number | undefined;
      let bv: string | number | undefined;
      switch (sort.key) {
        case "name":
          av = a.name;
          bv = b.name;
          break;
        case "layer":
          av = a.layer;
          bv = b.layer;
          break;
        case "profile":
          // Best balance sheet first when ascending; unresolved rows sort last either way.
          av = a.tier ? TIER_ORDER.indexOf(a.tier) : undefined;
          bv = b.tier ? TIER_ORDER.indexOf(b.tier) : undefined;
          break;
        case "ticker":
          av = a.symbol;
          bv = b.symbol;
          break;
        case "price":
          av = a.price;
          bv = b.price;
          break;
        case "chgPct":
          av = a.changePercent;
          bv = b.changePercent;
          break;
        case "range":
          av = a.price;
          bv = b.price;
          break;
        case "fundEntry":
        case "techEntry": {
          // Deepest "below range" first, then "touched," then "above"/unknown — i.e. the
          // most clearly-in-the-zone candidates sort to the top. Expressed as (ceiling -
          // dayLow): the bigger the gap below the ceiling, the stronger/deeper the touch.
          // The technical column's ceiling is the raw Bollinger lower band (matching
          // techTouch above), not its displayed priceHigh — see the note by techTouch.
          const aCeiling = sort.key === "fundEntry" ? a.fundRange?.priceHigh : a.techRange?.referenceLevel;
          const bCeiling = sort.key === "fundEntry" ? b.fundRange?.priceHigh : b.techRange?.referenceLevel;
          av = typeof aCeiling === "number" && typeof a.low === "number" ? aCeiling - a.low : -Infinity;
          bv = typeof bCeiling === "number" && typeof b.low === "number" ? bCeiling - b.low : -Infinity;
          break;
        }
        case "asOf":
          av = a.timestamp;
          bv = b.timestamp;
          break;
      }
      const an = av === undefined || av === null;
      const bn = bv === undefined || bv === null;
      if (an && bn) return 0;
      if (an) return 1;
      if (bn) return -1;
      if (typeof av === "string" && typeof bv === "string") return av.localeCompare(bv) * sort.dir;
      return ((av as number) - (bv as number)) * sort.dir;
    });
    return copy;
  }, [filtered, sort]);

  function toggleSort(key: SortKey) {
    setSort((prev) => ({ key, dir: prev.key === key ? ((-prev.dir) as 1 | -1) : -1 }));
  }

  return (
    <div className="mk-wrap">
      <div className="mk-head">
        <div>
          <h2>Public-market pricing</h2>
          <p>
            Every identifiable public ticker among the mapped companies. Private companies (OpenAI, Anthropic, Humain,
            Crusoe, and others) have no market price and are omitted. Click a row to open its detail view.
          </p>
        </div>
        <span className="mk-refresh">
          Live via Finnhub (US-listed only) · {loading ? "updating…" : `updated ${formatRelativeTime(lastUpdatedAt)}`}
          {" · refreshes every "}
          {formatPollLabel(pollMs)}
        </span>
      </div>
      {showEntryRanges && (
      <p className="mk-entry-note">
        Two independent entry-range reads, kept separate on purpose so you can see whether they agree.{" "}
        <b>Fundamental range</b> is a Buffett-style intrinsic-value band — the business&rsquo;s own owner
        earnings (DCF), its no-growth Earnings Power Value, and an earnings-yield anchor, triangulated
        into a band and discounted by a margin of safety. No peer multiples anywhere. Recomputed once a
        day and cached, not live.{" "}
        <b>Technical range</b> is an institutional accumulation zone — volume-profile nodes, swing lows,
        and anchored VWAP in confluence, shifted by the buyer-vs-seller money-flow read (Chaikin Money
        Flow, up/down volume, OBV) and sized by ATR. Recomputed live every refresh. Hover any range for
        the full methodology breakdown; the ✓/∼ seal tells you whether the inputs were verified or
        estimated. Neither uses risk/reward sizing{isAdmin && <> (that&rsquo;s the Trade Desk&rsquo;s job)</>}. &ldquo;Touched&rdquo;
        means today&rsquo;s low reached the zone&rsquo;s center — a reference point, not a recommendation.
        {entryRangeData && entryRangeData.computedToday < entryRangeData.totalSymbols && (
          <span className="mk-entry-progress">
            {" "}
            Computing today&rsquo;s fundamental ranges: {entryRangeData.computedToday}/{entryRangeData.totalSymbols}…
          </span>
        )}
      </p>
      )}
      <div className="mk-categories" role="tablist" aria-label="Filter by category">
        {categories.map((c) => (
          <button
            key={c}
            className={`mk-cat ${category === c ? "active" : ""}`}
            role="tab"
            aria-selected={category === c}
            onClick={() => setCategory(c)}
          >
            {c}
            {c !== ALL_CATEGORIES && (
              <span className="mk-cat-count">{rows.filter((r) => r.layer === c).length}</span>
            )}
          </button>
        ))}
      </div>
      {showEntryRanges && (
        <>
          <div className="mk-categories" role="tablist" aria-label="Filter by cash-flow profile">
            <span className="mk-filter-label" title="Computed from SEC filings: free cash flow, debt load and how steady the record is. Refreshes when a company files a new 10-K or 10-Q.">
              Cash-flow profile
            </span>
            {[{ t: ALL, n: rows.length }, ...profileChips].map(({ t, n }) => (
              <button
                key={t}
                className={`mk-cat ${profile === t ? "active" : ""}`}
                role="tab"
                aria-selected={profile === t}
                title={t === ALL ? undefined : TIER_HELP[t as Tier]}
                onClick={() => setProfile(t)}
              >
                {t}
                {t !== ALL && <span className="mk-cat-count">{n}</span>}
              </button>
            ))}
            {screenData && screenData.pending > 0 && (
              <span className="mk-entry-progress"> Reading SEC filings: {screenData.pending} companies left…</span>
            )}
          </div>
          <div className="mk-categories" role="tablist" aria-label="Filter by pharma and biotech tie">
            <span
              className="mk-filter-label"
              title={`Hand-researched from each company's latest 10-K as of ${HEALTH_TIES_AS_OF}; only some symbols were assessed. Not refreshed automatically.`}
            >
              Pharma / biotech tie
            </span>
            {[{ h: ALL as HealthFilter, n: rows.length }, ...healthChips].map(({ h, n }) => (
              <button
                key={h}
                className={`mk-cat ${health === h ? "active" : ""}`}
                role="tab"
                aria-selected={health === h}
                onClick={() => setHealth(h)}
              >
                {h === ALL ? ALL : h === "none" ? "No tie found" : h === "unassessed" ? "Not assessed" : HEALTH_TIE_LABEL[h]}
                {h !== ALL && <span className="mk-cat-count">{n}</span>}
              </button>
            ))}
          </div>
        </>
      )}
      <div style={{ overflowX: "auto" }}>
        <table className="mk-table">
          <thead>
            <tr>
              <th onClick={() => toggleSort("name")}>Company</th>
              <th onClick={() => toggleSort("layer")}>Category</th>
              {showEntryRanges && <th onClick={() => toggleSort("profile")}>Cash-flow profile</th>}
              <th onClick={() => toggleSort("ticker")}>Ticker</th>
              <th className="num" onClick={() => toggleSort("price")}>
                Price
              </th>
              <th className="num" onClick={() => toggleSort("chgPct")}>
                Change
              </th>
              <th className="num">Day range</th>
              {showEntryRanges && (
                <>
                  <th className="num" onClick={() => toggleSort("fundEntry")}>
                    Fundamental range
                  </th>
                  <th className="num" onClick={() => toggleSort("techEntry")}>
                    Technical range
                  </th>
                </>
              )}
              <th onClick={() => toggleSort("asOf")}>As of</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => {
              const dir = changeDirection(r.changePercent);
              const clickable = r.isUS;
              return (
                <tr key={r.nodeId + r.symbol}>
                  {canOpenMap ? (
                    <td className="co" onClick={() => onSelectNode(r.nodeId)}>
                      {r.name}
                    </td>
                  ) : (
                    <td>{r.name}</td>
                  )}
                  <td className="exch">{r.layer}</td>
                  {showEntryRanges && (
                    <td className="exch mk-profile" title={profileTitle(r.screenEntry)}>
                      {r.tier ? (
                        <>
                          {r.tier}
                          {r.screenEntry?.status === "ready" && r.screenEntry.result.stale && " ⚠"}
                          {r.health !== "none" && r.health !== "unassessed" && (
                            <span className="mk-health" title={HEALTH_TIES[r.symbol.toUpperCase()]?.note}>
                              {" "}
                              ⚕
                            </span>
                          )}
                        </>
                      ) : (
                        "computing…"
                      )}
                    </td>
                  )}
                  <td>
                    {r.symbol}
                    <span className="exch"> {r.exchange}</span>
                  </td>
                  <td
                    className="num"
                    style={clickable ? { cursor: "pointer" } : undefined}
                    onClick={() => clickable && onOpenStock(r.symbol)}
                  >
                    {clickable ? (
                      typeof r.price === "number" ? (
                        formatPrice(r.price, r.symbol)
                      ) : r.errored ? (
                        <span className="unavail">unavailable</span>
                      ) : (
                        <span className="exch">loading…</span>
                      )
                    ) : (
                      <span className="unavail">{r.note ?? "unavailable"}</span>
                    )}
                  </td>
                  <td className="num">
                    {typeof r.changePercent === "number" ? (
                      <span className={`chg ${dir}`}>{formatChangePercent(r.changePercent)}</span>
                    ) : (
                      <span className="exch">—</span>
                    )}
                  </td>
                  <td className="num">
                    {typeof r.low === "number" && typeof r.high === "number" ? (
                      `${formatPrice(r.low, r.symbol)}–${formatPrice(r.high, r.symbol)}`
                    ) : (
                      <span className="exch">—</span>
                    )}
                  </td>
                  {showEntryRanges && (
                  <>
                  <td className="num">
                    {!r.isUS ? (
                      <span className="exch">N/A</span>
                    ) : r.fundRange ? (
                      <EntryRangeCell
                        {...fundamentalTip(r.fundRange, r.symbol)}
                        seal={r.fundRange.seal}
                        touch={r.fundTouch}
                      >
                        {formatPrice(r.fundRange.priceLow, r.symbol)}–{formatPrice(r.fundRange.priceHigh, r.symbol)}
                      </EntryRangeCell>
                    ) : r.fundUnavailable ? (
                      <span className="exch" title="The business has no positive owner earnings to value — an honest 'cannot be valued on earnings' rather than a sales-multiple guess.">no data</span>
                    ) : (
                      <span className="exch">computing…</span>
                    )}
                  </td>
                  <td className="num">
                    {!r.isUS ? (
                      <span className="exch">N/A</span>
                    ) : r.techRange ? (
                      <EntryRangeCell
                        {...technicalTip(r.techRange, r.symbol)}
                        seal={r.techRange.seal}
                        touch={r.techTouch}
                      >
                        {formatPrice(r.techRange.priceLow, r.symbol)}–{formatPrice(r.techRange.priceHigh, r.symbol)}
                      </EntryRangeCell>
                    ) : r.techUnavailable ? (
                      <span className="exch" title="Not enough price history for a volume-profile read (needs 60+ sessions).">no data</span>
                    ) : (
                      <span className="exch">computing…</span>
                    )}
                  </td>
                  </>
                  )}
                  <td className="exch">
                    {r.isUS ? (typeof r.timestamp === "number" ? formatTimestamp(r.timestamp) : "—") : "N/A"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
