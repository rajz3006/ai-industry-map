"use client";

import { useMemo, useState } from "react";
import type { CapName, PooledSymbolRow, SweepPooledResponse } from "@/lib/sweep/apiTypes";
import { BaselinesTable, ByYearTable, FunnelRows, PortfolioCurve, SplitTable, StatsTable } from "./BacktestParts";
import { DataNote } from "./SymbolDetail";
import InfoTip from "../InfoTip";
import { TIP } from "./terms";
import { useSweepApi } from "./useSweepApi";
import { money, pct, signedPct, signedR, sweepDate, tone } from "./format";

const CAP_LABEL: Record<CapName, string> = {
  maxOpenTrades: "Too many open trades",
  maxOpenRisk: "Too much open risk",
  maxPositionSize: "Position too large (made smaller)",
  sector: "Too many in one sector",
  correlation: "Moves too much like an open trade",
  symbolOpen: "Stock already has a trade",
  shortPrice: "Short sale of a stock under $5",
  zeroShares: "Size is less than 1 share",
};

type SortKey = "totalR" | "trades" | "longTotalR" | "shortTotalR" | "symbol";

export default function PooledView({ onBack, onOpenSymbol }: { onBack: () => void; onOpenSymbol: (s: string) => void }) {
  const { data, error, loading, retry } = useSweepApi<SweepPooledResponse>("/api/sweep?view=pooled");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "totalR", dir: -1 });

  const rows = useMemo(() => {
    if (!data) return [];
    const val = (r: PooledSymbolRow) => (sort.key === "symbol" ? r.symbol : r[sort.key]);
    return [...data.perSymbol].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number);
      return c * sort.dir;
    });
  }, [data, sort]);

  const back = (
    <button className="sweep-back" onClick={onBack}>
      ← Back to all stocks
    </button>
  );

  if (loading) {
    return (
      <div className="sweep-detail">
        {back}
        <p className="sweep-loading">Loading the results for all stocks. The first load each day can take up to a minute.</p>
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="sweep-detail">
        {back}
        <div className="sweep-error" role="alert">
          <p>We could not load the results for all stocks.</p>
          {error && <p className="sweep-note">{error}</p>}
          <button className="sweep-btn" onClick={retry}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  const p = data.portfolio;
  const th = (key: SortKey, label: string, num = true) => (
    <th
      className={num ? "num" : ""}
      aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
      onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === "symbol" ? 1 : -1 }))}
    >
      {label}
      {sort.key === key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
    </th>
  );
  const skipped = (Object.entries(p.skippedByCap) as [CapName, number][]).filter(([, n]) => n > 0);

  return (
    <div className="sweep-detail">
      {back}
      <header className="sweep-detail-head">
        <h2>How the strategy did on all stocks</h2>
        <span className="sweep-cat">
          {data.symbolCount} stocks · {data.totalTrades} trades · data to {sweepDate(data.asOfSession)}
        </span>
      </header>

      <div className="sweep-warn">
        {data.notProven && (
          <p>
            <b>Not proven.</b> All stocks together have {data.totalTrades} trades. A result needs at least 100 trades before we
            can trust it. Use these numbers only as a first check.
          </p>
        )}
        <p>{data.dataNote.survivorship}</p>
        <p>We set the rules on one stock (MSFT). The row &ldquo;All stocks except MSFT&rdquo; is a fairer test.</p>
      </div>
      {data.verdict.length > 0 && (
        <div className="sweep-verdict">
          {data.verdict.map((v, i) => (
            <p key={i}>{v}</p>
          ))}
        </div>
      )}

      <section className="sweep-panel">
        <h3>All trades together</h3>
        <StatsTable stats={{ long: data.long.stats, short: data.short.stats }} />
        <FunnelRows funnel={{ long: data.long.funnel, short: data.short.funnel }} />
        <BaselinesTable
          stats={{ long: data.long.stats, short: data.short.stats }}
          baselines={{ long: data.long.baselines, short: data.short.baselines }}
          buyAndHold={{
            totalReturnPct: p.buyAndHold.totalReturnPct,
            label: "The same amount of money in each stock on the first day, kept to the end. The account test below shows the details.",
          }}
        />
        <SplitTable
          title="Costs"
          note="A good result must stay good when the costs are two times larger."
          rows={[
            { label: "Before costs", long: data.long.statsGross, short: data.short.statsGross },
            { label: "Costs ×1", long: data.long.stats, short: data.short.stats },
            { label: "Costs ×2", long: data.long.statsCosts2x, short: data.short.statsCosts2x },
          ]}
        />
        <SplitTable
          title="Test period, trend and MSFT"
          tip={TIP.inSample}
          note="Data from 2021 and later is the fair test. For the trend, we compare the close on the signal day with the 200-day average."
          rows={[
            { label: "2016–2020 (in sample)", long: data.long.inSample, short: data.short.inSample },
            { label: "2021 and later (out of sample)", long: data.long.outOfSample, short: data.short.outOfSample },
            { label: "Close above the 200-day average", long: data.long.byTrend.above, short: data.short.byTrend.above },
            { label: "Close below the 200-day average", long: data.long.byTrend.below, short: data.short.byTrend.below },
            { label: "All stocks except MSFT", long: data.long.excludingMsft, short: data.short.excludingMsft },
          ]}
        />
        <ByYearTable byYear={{ long: data.long.byYear, short: data.short.byYear }} />
      </section>

      <section className="sweep-panel">
        <h3>Account test with {money(p.startEquity)}</h3>
        <p className="sweep-note">
          One account takes the signals in date order, from {sweepDate(p.startDate)} to {sweepDate(p.endDate)}. Each trade
          risks {pct(p.params.riskPct, 1)} of the account. The account has a maximum of {p.params.maxOpenTrades} open trades
          at one time. The total open risk is a maximum of {pct(p.params.maxOpenRiskPct, 1)}. Each sector has a maximum of{" "}
          {p.params.maxPerSector} trades on each side.
        </p>
        <div className="sweep-tiles sweep-tiles-sm">
          <div className="sweep-tile">
            <span className="sweep-tile-label">
              Strategy end value
              <InfoTip text={TIP.perYear} floating />
            </span>
            <b className="sweep-tile-value">{money(p.finalEquity)}</b>
            <span className={`sweep-tile-sub sweep-r ${tone(p.totalReturnPct)}`}>
              {signedPct(p.totalReturnPct)}
              {p.cagrPct !== null ? ` · ${signedPct(p.cagrPct)} a year` : ""}
            </span>
          </div>
          <div className="sweep-tile">
            <span className="sweep-tile-label">Buy and hold end value</span>
            <b className="sweep-tile-value">{money(p.buyAndHold.finalEquity)}</b>
            <span className={`sweep-tile-sub sweep-r ${tone(p.buyAndHold.totalReturnPct)}`}>
              {signedPct(p.buyAndHold.totalReturnPct)}
              {p.buyAndHold.cagrPct !== null ? ` · ${signedPct(p.buyAndHold.cagrPct)} a year` : ""}
            </span>
          </div>
          <div className="sweep-tile">
            <span className="sweep-tile-label">
              Largest drop
              <InfoTip text="The largest fall of the account value from its highest point, in percent." floating />
            </span>
            <b className="sweep-tile-value">{p.maxDrawdownPct.toFixed(1)}%</b>
            <span className="sweep-tile-sub">Buy and hold: {p.buyAndHold.maxDrawdownPct.toFixed(1)}%</span>
          </div>
          <div className="sweep-tile">
            <span className="sweep-tile-label">Trades taken</span>
            <b className="sweep-tile-value">{p.tradesTaken}</b>
            <span className="sweep-tile-sub">of {p.signals} signals</span>
          </div>
        </div>
        <PortfolioCurve a={p.equityCurve} b={p.buyAndHold.equityCurve} />
        <p className="sweep-legend-inline">
          <i className="ln sweep-eq-strat-sw" /> Strategy <i className="ln dash sweep-eq-bh-sw" /> Equal-weight buy and hold
        </p>
        <div className="sweep-sub">
          <h4>Signals that the limits stopped</h4>
          {skipped.length === 0 ? (
            <p className="sweep-empty">The limits stopped no signals.</p>
          ) : (
            <ul className="sweep-caps">
              {skipped.map(([k, n]) => (
                <li key={k}>
                  {CAP_LABEL[k]}: <b>{n}</b>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="sweep-panel">
        <h3>Each stock</h3>
        <p className="sweep-note">
          Select a stock to open its page. Results are in R, after costs. The number of trades is in brackets. Select a
          column heading to sort.
        </p>
        <div className="sweep-scroll">
          <table className="mk-table sweep-table sweep-wrap-head">
            <thead>
              <tr>
                {th("symbol", "Stock", false)}
                <th className="sweep-hide-sm">Category</th>
                {th("longTotalR", "Long R")}
                {th("shortTotalR", "Short R")}
                {th("trades", "Trades")}
                {th("totalR", "Total R")}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.symbol}
                  className="sweep-click"
                  tabIndex={0}
                  onClick={() => onOpenSymbol(r.symbol)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenSymbol(r.symbol);
                    }
                  }}
                >
                  <td>
                    <b>{r.symbol}</b>
                  </td>
                  <td className="sweep-muted sweep-hide-sm">{r.category}</td>
                  <td className="num">
                    <span className={`sweep-r ${tone(r.longTotalR)}`}>{signedR(r.longTotalR, 1)}</span>{" "}
                    <small>({r.longTrades})</small>
                  </td>
                  <td className="num">
                    <span className={`sweep-r ${tone(r.shortTotalR)}`}>{signedR(r.shortTotalR, 1)}</span>{" "}
                    <small>({r.shortTrades})</small>
                  </td>
                  <td className="num">{r.trades}</td>
                  <td className="num">
                    <span className={`sweep-r ${tone(r.totalR)}`}>{signedR(r.totalR, 1)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <DataNote note={data.dataNote} />
    </div>
  );
}
