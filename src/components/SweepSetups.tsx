"use client";

import { useMemo, useState } from "react";
import type { SweepListResponse, SweepListRow, SweepListSide } from "@/lib/sweep/apiTypes";
import InfoTip from "./InfoTip";
import SymbolDetail from "./sweep/SymbolDetail";
import PooledView from "./sweep/PooledView";
import DurableView from "./sweep/DurableView";
import { useIsAdmin } from "./SessionProvider";
import { DataNote } from "./sweep/SymbolDetail";
import { useSweepApi } from "./sweep/useSweepApi";
import { px, signedR, sweepDate, tone } from "./sweep/format";
import { TIP } from "./sweep/terms";

type View = { kind: "list" } | { kind: "symbol"; symbol: string; from: "list" | "pooled" } | { kind: "pooled" };
type Filter = "all" | "buy" | "short" | "in-progress" | "in-trade" | "waiting";
type SortKey = "signal" | "symbol" | "backtest";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "buy", label: "Ready to buy" },
  { key: "short", label: "Ready to sell short" },
  { key: "in-progress", label: "Setup in progress" },
  { key: "in-trade", label: "In a trade" },
  { key: "waiting", label: "Waiting" },
];

function matches(r: SweepListRow, f: Filter): boolean {
  if (f === "all") return true;
  return r.flag === f || r.long.flag === f || r.short.flag === f;
}

/** The side whose setup is further along (for the "Step n of 4" badge). */
function leadSide(r: SweepListRow): { side: "long" | "short"; s: SweepListSide } {
  const l = r.long;
  const s = r.short;
  const lp = l.flag === "in-progress" ? l.step : -1;
  const sp = s.flag === "in-progress" ? s.step : -1;
  return sp > lp ? { side: "short", s } : { side: "long", s: l };
}

function FlagBadge({ r }: { r: SweepListRow }) {
  switch (r.flag) {
    case "buy":
      return <span className="sweep-flag buy">Buy signal</span>;
    case "short":
      return <span className="sweep-flag short">Short signal</span>;
    case "in-trade": {
      const side = r.long.flag === "in-trade" ? "long" : "short";
      return (
        <span className="sweep-flag trade">
          In trade ({side}) {r.openTradeR !== null ? signedR(r.openTradeR, 1) : ""}
        </span>
      );
    }
    case "in-progress": {
      const { side, s } = leadSide(r);
      return (
        <span className="sweep-flag progress">
          Step {s.step} of 4 · {side}
        </span>
      );
    }
    case "waiting":
      return <span className="sweep-flag wait">Waiting</span>;
    default:
      return (
        <span className="sweep-flag nodata" title={r.errorReason ?? undefined}>
          No data
        </span>
      );
  }
}

function StepDots({ s, side, tag }: { s: SweepListSide; side: "long" | "short"; tag?: string }) {
  if (s.state === "DATA_ERROR") return <span className="sweep-muted">—</span>;
  return (
    <span className="sweep-steps" aria-label={`${side === "long" ? "Long" : "Short"}: step ${s.step} of 4`}>
      {tag && <span className="sweep-steps-tag">{tag}</span>}
      <span className="sweep-dots" aria-hidden="true">
        {[1, 2, 3, 4].map((i) => (
          <i key={i} className={i <= s.step ? `on ${side}` : ""} />
        ))}
      </span>
      <span className="sweep-steps-text">{s.step} of 4</span>
    </span>
  );
}

function PoolCell({ s }: { s: SweepListSide }) {
  if (s.nearestPool === null) return <span className="sweep-muted">none</span>;
  return (
    <>
      {px(s.nearestPool)}
      {s.distanceAtr !== null && <small className="sweep-block">{s.distanceAtr.toFixed(1)} ATR</small>}
    </>
  );
}

function nextDeadline(r: SweepListRow): string | null {
  const ds = [r.long.nextDeadline, r.short.nextDeadline].filter((d): d is string => !!d).sort();
  return ds[0] ?? null;
}

function BacktestCell({ r }: { r: SweepListRow }) {
  const l = r.backtest.long;
  const s = r.backtest.short;
  const trades = l.trades + s.trades;
  const total = l.totalR + s.totalR;
  if (trades === 0) return <span className="sweep-muted">0 trades</span>;
  return (
    <span title={`Long: ${l.trades} trades, ${signedR(l.totalR, 1)}. Short: ${s.trades} trades, ${signedR(s.totalR, 1)}.`}>
      {trades} · <span className={`sweep-r ${tone(total)}`}>{signedR(total, 1)}</span>
    </span>
  );
}

function SweepList({
  onOpen,
  onPooled,
}: {
  onOpen: (symbol: string) => void;
  onPooled: () => void;
}) {
  const { data, error, loading, retry } = useSweepApi<SweepListResponse>("/api/sweep");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<SortKey>("signal");

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, buy: 0, short: 0, "in-progress": 0, "in-trade": 0, waiting: 0 };
    for (const r of data?.rows ?? []) for (const f of FILTERS) if (matches(r, f.key)) c[f.key]++;
    return c;
  }, [data]);

  const rows = useMemo(() => {
    const list = (data?.rows ?? []).filter((r) => matches(r, filter));
    if (sort === "symbol") return [...list].sort((a, b) => a.symbol.localeCompare(b.symbol));
    if (sort === "backtest") {
      const t = (r: SweepListRow) => r.backtest.long.totalR + r.backtest.short.totalR;
      return [...list].sort((a, b) => t(b) - t(a));
    }
    return list; // the API sorts by closest to a signal, with "No data" rows last
  }, [data, filter, sort]);

  return (
    <>
      <div className="sweep-intro">
        <p>
          This tab looks for one setup on each stock. First, the price goes just past a recent low or high (a sweep)
          <InfoTip text={TIP.sweep} floating />. Then a strong day moves the price back. The rules use only daily bars
          from completed sessions.
        </p>
        <p>
          The data is from the last completed session:{" "}
          <b>{data ? sweepDate(data.asOfSession) : loading ? "loading…" : "—"}</b>. This tab does not give investment
          advice.
        </p>
      </div>

      <div className="sweep-listbar">
        <div className="sweep-chips" role="group" aria-label="Filter stocks">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              className={`sweep-chip ${filter === f.key ? "active" : ""}`}
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
              {data && <span className="sweep-chip-n">{counts[f.key]}</span>}
            </button>
          ))}
        </div>
        <div className="sweep-listbar-right">
          <label className="sweep-sort">
            <span>Sort</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
              <option value="signal">Closest to a signal</option>
              <option value="symbol">Stock A to Z</option>
              <option value="backtest">Best backtest</option>
            </select>
          </label>
          <button className="sweep-btn" onClick={onPooled}>
            How the strategy did on all stocks →
          </button>
        </div>
      </div>

      {loading && <p className="sweep-loading">Loading all stocks. The first load each day can take up to a minute.</p>}
      {error && (
        <div className="sweep-error" role="alert">
          <p>We could not load the stock list.</p>
          <p className="sweep-note">{error}</p>
          <button className="sweep-btn" onClick={retry}>
            Try again
          </button>
        </div>
      )}

      {data && (
        <>
          <div className="sweep-scroll">
            <table className="mk-table sweep-table sweep-list">
              <thead>
                <tr>
                  <th>Stock</th>
                  <th className="num sweep-hide-sm">Last close</th>
                  <th>Status</th>
                  <th className="sweep-hide-sm">Long step</th>
                  <th className="sweep-hide-sm">Short step</th>
                  <th className="sweep-show-sm-cell">Steps</th>
                  <th className="num sweep-hide-sm">
                    Pool below
                    <InfoTip text={TIP.poolBelow} floating />
                  </th>
                  <th className="num sweep-hide-sm">
                    Pool above
                    <InfoTip text={TIP.poolAbove} floating />
                  </th>
                  <th className="sweep-hide-sm">
                    Step ends
                    <InfoTip text="The last day for the next step. If the step does not come by this day, the setup fails." floating />
                  </th>
                  <th className="num">
                    Backtest
                    <InfoTip
                      text="The number of closed trades in the backtest, and their total result in R after costs. Long and short trades are together."
                      floating
                    />
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={10} className="sweep-empty">
                      No stocks match this filter today.
                    </td>
                  </tr>
                )}
                {rows.map((r) => (
                  <tr
                    key={r.symbol}
                    className={`sweep-click sweep-row-${r.flag}`}
                    tabIndex={0}
                    onClick={() => onOpen(r.symbol)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpen(r.symbol);
                      }
                    }}
                  >
                    <td>
                      <b className="sweep-sym">{r.symbol}</b>
                      <span className="sweep-name">{r.name}</span>
                    </td>
                    <td className="num sweep-hide-sm">{px(r.lastClose)}</td>
                    <td>
                      <FlagBadge r={r} />
                      {r.flag === "data-error" && r.errorReason && <small className="sweep-block sweep-muted">{r.errorReason}</small>}
                    </td>
                    <td className="sweep-hide-sm">
                      <StepDots s={r.long} side="long" />
                    </td>
                    <td className="sweep-hide-sm">
                      <StepDots s={r.short} side="short" />
                    </td>
                    <td className="sweep-show-sm-cell">
                      <StepDots s={r.long} side="long" tag="L" />
                      <StepDots s={r.short} side="short" tag="S" />
                    </td>
                    <td className="num sweep-hide-sm">
                      <PoolCell s={r.long} />
                    </td>
                    <td className="num sweep-hide-sm">
                      <PoolCell s={r.short} />
                    </td>
                    <td className="sweep-hide-sm">
                      {nextDeadline(r) ? sweepDate(nextDeadline(r), true) : <span className="sweep-muted">—</span>}
                    </td>
                    <td className="num">
                      <BacktestCell r={r} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <DataNote note={data.dataNote} />
        </>
      )}
    </>
  );
}

/** The "Sweep Setups" tab: a list of every Markets stock, a page per stock, and the all-stocks backtest. */
export default function SweepSetups() {
  const [view, setView] = useState<View>({ kind: "list" });
  // The list and the pooled view stay mounted once opened, so Back keeps filters and skips a reload.
  const [pooledOpened, setPooledOpened] = useState(false);
  // Admin only: the "Durable rotation" paper bot, next to the list.
  const isAdmin = useIsAdmin();
  const [section, setSection] = useState<"setups" | "durable">("setups");
  const showDurable = isAdmin && section === "durable";

  function go(next: View) {
    if (next.kind === "pooled") setPooledOpened(true);
    setView(next);
    // A new view starts at its top, like a new page.
    requestAnimationFrame(() => document.querySelector(".sweep-wrap")?.scrollIntoView({ block: "start" }));
  }

  return (
    <div className="sweep-wrap">
      <div className="sweep-head">
        <h2>Sweep Setups</h2>
        {isAdmin && (
          <div className="sweep-chips durable-switch" role="group" aria-label="Choose a view">
            <button className={`sweep-chip ${section === "setups" ? "active" : ""}`} aria-pressed={section === "setups"} onClick={() => setSection("setups")}>
              Stocks
            </button>
            <button className={`sweep-chip ${section === "durable" ? "active" : ""}`} aria-pressed={section === "durable"} onClick={() => setSection("durable")}>
              Durable rotation
            </button>
          </div>
        )}
      </div>
      {showDurable && <DurableView />}
      <div hidden={showDurable || view.kind !== "list"}>
        <SweepList onOpen={(symbol) => go({ kind: "symbol", symbol, from: "list" })} onPooled={() => go({ kind: "pooled" })} />
      </div>
      {pooledOpened && (
        <div hidden={showDurable || view.kind !== "pooled"}>
          <PooledView
            onBack={() => go({ kind: "list" })}
            onOpenSymbol={(symbol) => go({ kind: "symbol", symbol, from: "pooled" })}
          />
        </div>
      )}
      {!showDurable && view.kind === "symbol" && (
        <SymbolDetail
          key={view.symbol}
          symbol={view.symbol}
          backLabel={view.from === "pooled" ? "← Back to the results for all stocks" : "← Back to all stocks"}
          onBack={() => go({ kind: view.from })}
        />
      )}
    </div>
  );
}
