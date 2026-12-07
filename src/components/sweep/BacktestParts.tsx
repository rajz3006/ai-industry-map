"use client";

import { useEffect, useRef, useState } from "react";
import type {
  BacktestTradeRow,
  BuyAndHoldBaseline,
  EquityPoint,
  SideBaselines,
  TradeStats,
  YearStats,
} from "@/lib/sweep/apiTypes";
import type { Funnel } from "@/lib/sweep/types";
import InfoTip from "../InfoTip";
import { TIP } from "./terms";
import { EXIT_LABEL, money, pct, px, signedPct, signedR, sweepDate, tone } from "./format";

type Pair<T> = { long: T; short: T };

/** Width of a container, for SVG charts that draw at real pixel size. */
function useWidth(initial = 600) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((e) => {
      const width = Math.floor(e[0]?.contentRect.width ?? 0);
      if (width > 0) setW(width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function R({ v, digits = 2 }: { v: number | null | undefined; digits?: number }) {
  return <span className={`sweep-r ${tone(v)}`}>{signedR(v, digits)}</span>;
}

function exitText(s: TradeStats): string {
  const e = s.exitReasons;
  return `${e.stop} stop · ${e.breakeven} breakeven · ${e.target} target · ${e.time} time stop`;
}

/** Long vs short headline stats, one metric per row. */
export function StatsTable({ stats, caption }: { stats: Pair<TradeStats>; caption?: string }) {
  const rows: { label: string; tip?: string; cell: (s: TradeStats) => React.ReactNode }[] = [
    { label: "Trades", cell: (s) => s.trades },
    { label: "Win rate", tip: "The percent of trades that ended with a gain.", cell: (s) => pct(s.winRate) },
    { label: "Average R", tip: TIP.r, cell: (s) => <R v={s.avgR} /> },
    { label: "Median R", tip: "The middle result. Half of the trades did better, and half did worse.", cell: (s) => <R v={s.medianR} /> },
    { label: "Total R", tip: "The sum of the results of all trades, in R.", cell: (s) => <R v={s.totalR} digits={1} /> },
    {
      label: "Profit factor",
      tip: TIP.profitFactor,
      cell: (s) => (s.profitFactor === null ? (s.trades > 0 ? "no losses" : "—") : s.profitFactor.toFixed(2)),
    },
    {
      label: "Largest drop",
      tip: TIP.drawdown,
      cell: (s) => (
        <>
          {s.maxDrawdownR.toFixed(1)}R · {pct(s.maxDrawdownPct, 1)}
        </>
      ),
    },
    { label: "Average days held", cell: (s) => (s.avgDaysHeld === null ? "—" : s.avgDaysHeld.toFixed(1)) },
    { label: "How trades ended", tip: TIP.exits, cell: (s) => (s.trades ? exitText(s) : "—") },
    {
      label: "Average R, 90% range",
      tip: "We picked the trades again at random 2,000 times. In 90% of the picks, the average R was in this range. If the range includes 0, the result proves nothing.",
      cell: (s) => (s.avgRCI90 ? `${signedR(s.avgRCI90.low)} to ${signedR(s.avgRCI90.high)}` : "—"),
    },
  ];
  return (
    <div className="sweep-scroll sweep-stack-box">
      <table className="mk-table sweep-table sweep-stats sweep-stack">
        {caption && <caption>{caption}</caption>}
        <thead>
          <tr>
            <th>Result after costs</th>
            <th className="num">Long</th>
            <th className="num">Short</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td className="sweep-rowlabel">
                {r.label}
                {r.tip && <InfoTip text={r.tip} floating />}
              </td>
              <td className="num" data-label="Long">
                {r.cell(stats.long)}
              </td>
              <td className="num" data-label="Short">
                {r.cell(stats.short)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Several blocks of trades (costs, sample split, trend) side by side for long and short. */
export function SplitTable({
  title,
  tip,
  note,
  rows,
}: {
  title: string;
  tip?: string;
  note?: string;
  rows: { label: string; long: TradeStats; short: TradeStats }[];
}) {
  return (
    <div className="sweep-sub">
      <h4>
        {title}
        {tip && <InfoTip text={tip} floating />}
      </h4>
      {note && <p className="sweep-note">{note}</p>}
      <div className="sweep-scroll sweep-stack-box">
        <table className="mk-table sweep-table sweep-stack sweep-stack-3">
          <thead>
            <tr>
              <th />
              <th className="num">Long trades</th>
              <th className="num">Long avg R</th>
              <th className="num">Long total R</th>
              <th className="num">Short trades</th>
              <th className="num">Short avg R</th>
              <th className="num">Short total R</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <td className="sweep-rowlabel">{r.label}</td>
                <td className="num" data-label="Long trades">
                  {r.long.trades}
                </td>
                <td className="num" data-label="Long avg R">
                  <R v={r.long.avgR} />
                </td>
                <td className="num" data-label="Long total R">
                  <R v={r.long.totalR} digits={1} />
                </td>
                <td className="num" data-label="Short trades">
                  {r.short.trades}
                </td>
                <td className="num" data-label="Short avg R">
                  <R v={r.short.avgR} />
                </td>
                <td className="num" data-label="Short total R">
                  <R v={r.short.totalR} digits={1} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ByYearTable({ byYear }: { byYear: Pair<YearStats[]> }) {
  const years = Array.from(new Set([...byYear.long.map((y) => y.year), ...byYear.short.map((y) => y.year)])).sort();
  const find = (list: YearStats[], y: number) => list.find((r) => r.year === y)?.stats ?? null;
  if (years.length === 0) return null;
  return (
    <div className="sweep-sub">
      <h4>By year</h4>
      <p className="sweep-note">Each trade counts in the year of its entry date.</p>
      <div className="sweep-scroll">
        <table className="mk-table sweep-table sweep-wrap-head">
          <thead>
            <tr>
              <th>Year</th>
              <th className="num">Long trades</th>
              <th className="num">Long total R</th>
              <th className="num">Short trades</th>
              <th className="num">Short total R</th>
            </tr>
          </thead>
          <tbody>
            {years.map((y) => {
              const l = find(byYear.long, y);
              const s = find(byYear.short, y);
              return (
                <tr key={y}>
                  <td>{y}</td>
                  <td className="num">{l?.trades ?? 0}</td>
                  <td className="num">{l ? <R v={l.totalR} digits={1} /> : "—"}</td>
                  <td className="num">{s?.trades ?? 0}</td>
                  <td className="num">{s ? <R v={s.totalR} digits={1} /> : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const FUNNEL_STEPS: { key: keyof Funnel; label: string }[] = [
  { key: "sweeps", label: "Sweeps" },
  { key: "displacements", label: "Displacements" },
  { key: "holds", label: "Holds" },
  { key: "momentumSignals", label: "Signals" },
  { key: "entries", label: "Entries" },
];

/** How many setups reached each step, as one bar row per side. */
export function FunnelRows({ funnel }: { funnel: Pair<Funnel> }) {
  return (
    <div className="sweep-sub">
      <h4>
        How far setups got
        <InfoTip text="Each bar shows how many setups passed that step. Most sweeps stop at step 2." floating />
      </h4>
      {(["long", "short"] as const).map((side) => {
        const f = funnel[side];
        const max = Math.max(1, f.sweeps);
        return (
          <div key={side} className="sweep-funnel">
            <span className="sweep-funnel-side">{side === "long" ? "Long" : "Short"}</span>
            <div className="sweep-funnel-bars">
              {FUNNEL_STEPS.map((s) => (
                <div key={s.key} className="sweep-funnel-step">
                  <div className="sweep-funnel-track">
                    <div className={`sweep-funnel-fill ${side}`} style={{ width: `${Math.max(2, (f[s.key] / max) * 100)}%` }} />
                  </div>
                  <span>
                    {s.label} <b>{f[s.key]}</b>
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
      <p className="sweep-note">
        Days with a swept pool: long {funnel.long.sweepDays}, short {funnel.short.sweepDays}. A sweep during an open setup
        does not start a new setup.
      </p>
    </div>
  );
}

/** Strategy result next to the three baselines, with a plain explanation of each. */
export function BaselinesTable({
  stats,
  baselines,
  buyAndHold,
}: {
  stats: Pair<TradeStats>;
  baselines: Pair<SideBaselines>;
  buyAndHold?: BuyAndHoldBaseline | { totalReturnPct: number | null; label: string };
}) {
  const rnd = (b: SideBaselines) => b.randomEntry;
  return (
    <div className="sweep-sub">
      <h4>Compare with simple methods</h4>
      <div className="sweep-scroll sweep-stack-box">
        <table className="mk-table sweep-table sweep-stack">
          <thead>
            <tr>
              <th>Method</th>
              <th className="num">Long</th>
              <th className="num">Short</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="sweep-rowlabel">
                <b>This strategy</b>
                <span className="sweep-cell-note">All four steps. The value is the average R per trade. The number of trades is in brackets.</span>
              </td>
              <td className="num" data-label="Long">
                <R v={stats.long.avgR} /> <small>({stats.long.trades})</small>
              </td>
              <td className="num" data-label="Short">
                <R v={stats.short.avgR} /> <small>({stats.short.trades})</small>
              </td>
            </tr>
            <tr>
              <td className="sweep-rowlabel">
                <b>Displacement only</b>
                <span className="sweep-cell-note">
                  Enters after step 2 and skips steps 3 and 4. This shows the effect of steps 3 and 4.
                </span>
              </td>
              <td className="num" data-label="Long">
                <R v={baselines.long.displacementOnly.avgR} /> <small>({baselines.long.displacementOnly.trades})</small>
              </td>
              <td className="num" data-label="Short">
                <R v={baselines.short.displacementOnly.avgR} /> <small>({baselines.short.displacementOnly.trades})</small>
              </td>
            </tr>
            <tr>
              <td className="sweep-rowlabel">
                <b>Random entry</b>
                <span className="sweep-cell-note">
                  The same number of trades on random days, {rnd(baselines.long).runs.toLocaleString()} times. The stop and exit
                  rules are the same. The second line is the range of 90% of the random runs. &ldquo;Beat&rdquo; is the
                  percent of random runs that did worse than the strategy.
                </span>
              </td>
              {(["long", "short"] as const).map((side) => {
                const r = rnd(baselines[side]);
                return (
                  <td key={side} className="num" data-label={side === "long" ? "Long" : "Short"}>
                    <R v={r.meanAvgR} />
                    {r.p5AvgR !== null && r.p95AvgR !== null && (
                      <small className="sweep-block">
                        {signedR(r.p5AvgR)} to {signedR(r.p95AvgR)}
                      </small>
                    )}
                    {r.realPercentile !== null && <small className="sweep-block">beat {r.realPercentile.toFixed(0)}%</small>}
                  </td>
                );
              })}
            </tr>
            {buyAndHold && (
              <tr>
                <td className="sweep-rowlabel">
                  <b>Buy and hold</b>
                  <span className="sweep-cell-note">
                    {"label" in buyAndHold
                      ? buyAndHold.label
                      : `Buy on ${sweepDate(buyAndHold.startDate)} and keep the stock to ${sweepDate(buyAndHold.endDate)}. ${
                          buyAndHold.dividendsIncluded ? "Dividends are included." : "Dividends are not included."
                        }`}
                  </span>
                </td>
                <td className="num sweep-span" colSpan={2}>
                  <span className={`sweep-r ${tone(buyAndHold.totalReturnPct)}`}>{signedPct(buyAndHold.totalReturnPct)}</span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Running total of R, one line per side, by exit date. */
export function EquityRCurve({ trades }: { trades: BacktestTradeRow[] }) {
  const [ref, width] = useWidth();
  const height = 150;
  const sorted = [...trades].sort((a, b) => a.exitDate.localeCompare(b.exitDate));
  if (sorted.length === 0) return null;
  const series = (["long", "short"] as const).map((side) => {
    let sum = 0;
    const pts = [{ date: sorted[0].entryDate, v: 0 }];
    for (const t of sorted) {
      if (t.side !== side) continue;
      sum += t.netR;
      pts.push({ date: t.exitDate, v: sum });
    }
    return { side, pts };
  });
  const dates = sorted.map((t) => t.exitDate);
  const d0 = Date.parse(sorted[0].entryDate);
  const d1 = Math.max(d0 + 1, Date.parse(dates[dates.length - 1]));
  const all = series.flatMap((s) => s.pts.map((p) => p.v));
  const lo = Math.min(0, ...all);
  const hi = Math.max(0, ...all);
  const span = hi - lo || 1;
  const padL = 36;
  const padR = 8;
  const top = 8;
  const plotH = height - 26;
  const x = (d: string) => padL + ((Date.parse(d) - d0) / (d1 - d0)) * (width - padL - padR);
  const y = (v: number) => top + ((hi - v) / span) * plotH;
  const path = (pts: { date: string; v: number }[]) =>
    pts.map((p, i) => `${i ? "L" : "M"}${x(p.date).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  return (
    <div className="sweep-sub">
      <h4>
        Running total in R
        <InfoTip text="The sum of the trade results so far, by exit date. One line for each side." floating />
      </h4>
      <div ref={ref} className="sweep-mini-chart">
        <svg width={width} height={height} role="img" aria-label="Running total of R for long and short trades">
          <line className="sweep-grid" x1={padL} x2={width - padR} y1={y(0)} y2={y(0)} />
          <text className="sweep-axis" x={2} y={y(hi) + 4}>
            {signedR(hi, 1)}
          </text>
          <text className="sweep-axis" x={2} y={y(0) + 4}>
            0R
          </text>
          {lo < 0 && (
            <text className="sweep-axis" x={2} y={y(lo)}>
              {signedR(lo, 1)}
            </text>
          )}
          <text className="sweep-axis" x={padL} y={height - 4}>
            {sorted[0].entryDate.slice(0, 4)}
          </text>
          <text className="sweep-axis" x={width - padR} y={height - 4} textAnchor="end">
            {dates[dates.length - 1].slice(0, 4)}
          </text>
          {series.map((s) =>
            s.pts.length > 1 ? (
              <path key={s.side} className={`sweep-eq ${s.side}`} d={path(s.pts)} />
            ) : null,
          )}
        </svg>
      </div>
      <p className="sweep-legend-inline">
        <i className="ln sweep-eq-long-sw" /> Long <i className="ln sweep-eq-short-sw" /> Short
      </p>
    </div>
  );
}

/** Account value of the portfolio simulation against equal-weight buy and hold. */
export function PortfolioCurve({ a, b }: { a: EquityPoint[]; b: EquityPoint[] }) {
  const [ref, width] = useWidth();
  const height = 200;
  if (a.length < 2) return null;
  const all = [...a, ...b];
  const d0 = Math.min(...all.map((p) => Date.parse(p.date)));
  const d1 = Math.max(d0 + 1, ...all.map((p) => Date.parse(p.date)));
  const lo = Math.min(...all.map((p) => p.equity));
  const hi = Math.max(...all.map((p) => p.equity));
  const span = hi - lo || 1;
  const padL = 58;
  const padR = 8;
  const top = 8;
  const plotH = height - 26;
  const x = (d: string) => padL + ((Date.parse(d) - d0) / (d1 - d0)) * (width - padL - padR);
  const y = (v: number) => top + ((hi - v) / span) * plotH;
  const path = (pts: EquityPoint[]) => pts.map((p, i) => `${i ? "L" : "M"}${x(p.date).toFixed(1)},${y(p.equity).toFixed(1)}`).join("");
  return (
    <div ref={ref} className="sweep-mini-chart">
      <svg width={width} height={height} role="img" aria-label="Account value over time: strategy and buy and hold">
        <text className="sweep-axis" x={2} y={y(hi) + 4}>
          {money(hi)}
        </text>
        <text className="sweep-axis" x={2} y={y(lo)}>
          {money(lo)}
        </text>
        <line className="sweep-grid" x1={padL} x2={width - padR} y1={y(lo)} y2={y(lo)} />
        <line className="sweep-grid" x1={padL} x2={width - padR} y1={y(hi)} y2={y(hi)} />
        <text className="sweep-axis" x={padL} y={height - 4}>
          {a[0].date.slice(0, 4)}
        </text>
        <text className="sweep-axis" x={width - padR} y={height - 4} textAnchor="end">
          {a[a.length - 1].date.slice(0, 4)}
        </text>
        {b.length > 1 && <path className="sweep-eq bh" d={path(b)} />}
        <path className="sweep-eq strat" d={path(a)} />
      </svg>
    </div>
  );
}

/** Closed trades, newest first. A click selects a trade (the detail view shades it on the chart). */
export function TradeList({
  trades,
  showSymbol = false,
  selectedId,
  onSelect,
}: {
  trades: BacktestTradeRow[];
  showSymbol?: boolean;
  selectedId?: string | null;
  onSelect?: (t: BacktestTradeRow) => void;
}) {
  const sorted = [...trades].sort((a, b) => b.entryDate.localeCompare(a.entryDate));
  if (sorted.length === 0) return <p className="sweep-empty">No closed trades.</p>;
  return (
    <div className="sweep-scroll sweep-stack-box">
      <table className="mk-table sweep-table sweep-trades sweep-stack sweep-stack-3">
        <thead>
          <tr>
            {showSymbol && <th>Stock</th>}
            <th>Side</th>
            <th>Sweep date</th>
            <th>Entry date</th>
            <th className="num">Entry</th>
            <th className="num">Stop</th>
            <th className="num">Target</th>
            <th>Exit date</th>
            <th className="num">Exit</th>
            <th>Exit reason</th>
            <th className="num">Days held</th>
            <th className="num">Result</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((t) => (
            <tr
              key={t.id}
              className={`${onSelect ? "sweep-click" : ""} ${selectedId === t.id ? "selected" : ""}`}
              onClick={onSelect ? () => onSelect(t) : undefined}
              tabIndex={onSelect ? 0 : undefined}
              onKeyDown={
                onSelect
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelect(t);
                      }
                    }
                  : undefined
              }
            >
              {showSymbol && <td>{t.symbol}</td>}
              <td className="sweep-rowlabel">
                <span className={`sweep-side ${t.side}`}>{t.side === "long" ? "Long" : "Short"}</span>
                <span className="sweep-show-sm">
                  {" "}
                  · {sweepDate(t.entryDate)} · <R v={t.netR} />
                </span>
              </td>
              <td data-label="Sweep date">{t.sweepDate}</td>
              <td className="sweep-stack-dup" data-label="Entry date">
                {t.entryDate}
              </td>
              <td className="num" data-label="Entry">
                {px(t.entry)}
              </td>
              <td className="num" data-label="Stop">
                {px(t.stop)}
              </td>
              <td className="num" data-label="Target">
                {px(t.target)}
              </td>
              <td data-label="Exit date">{t.exitDate}</td>
              <td className="num" data-label="Exit">
                {px(t.exitPrice)}
              </td>
              <td data-label="Exit reason">
                {EXIT_LABEL[t.exitReason]}
                {t.partialDone && t.exitReason !== "target" ? " (half taken)" : ""}
              </td>
              <td className="num" data-label="Days held">
                {t.daysHeld}
              </td>
              <td className="num sweep-stack-dup" data-label="Result">
                <R v={t.netR} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
