"use client";

import { useState } from "react";
import type { SweepSymbolResponse, SymbolBacktestReport, SweepDataNote } from "@/lib/sweep/apiTypes";
import type { ChecklistStatus, FailReason, SideSnapshot, SymbolSnapshot } from "@/lib/sweep/types";
import InfoTip from "../InfoTip";
import SweepChart, { type ChartHighlight } from "./SweepChart";
import {
  BaselinesTable,
  ByYearTable,
  EquityRCurve,
  FunnelRows,
  SplitTable,
  StatsTable,
  TradeList,
} from "./BacktestParts";
import { useSweepApi } from "./useSweepApi";
import { STEP_TIPS, TIP } from "./terms";
import { money, pct, px, signedR, sweepDate, tone } from "./format";

const STATUS_LABEL: Record<ChecklistStatus, string> = {
  waiting: "waiting",
  now: "now",
  done: "done",
  failed: "failed",
  "far away": "far away",
};

const FAIL_TEXT: Record<FailReason, string> = {
  breakdown: "The price went past the floor (long) or the ceiling (short). That move is not a sweep.",
  no_displacement: "No strong day came in time for step 2.",
  hold_failed: "A close went back past the pool. The hold failed.",
  lost_level: "A close went back past the pool before the momentum signal.",
  expired: "The momentum signal did not come in time.",
  stale: "The signal date was before a day that the scan already checked. Nobody could use this signal.",
};

const STATE_TEXT: Record<SideSnapshot["state"], string> = {
  IDLE: "Waiting for a sweep",
  SWEPT: "Sweep done, waiting for step 2",
  HOLDING: "Displacement done, waiting for the hold",
  MOMENTUM_WATCH: "Hold done, waiting for momentum",
  SIGNAL: "Signal today",
  IN_TRADE: "In a trade",
  DATA_ERROR: "No data",
};

/** Which tile matters most now: the pool on the side that is further along, else the closer pool. */
function focusSide(snap: SymbolSnapshot): "long" | "short" {
  const l = snap.long;
  const s = snap.short;
  if (l.step !== s.step) return l.step > s.step ? "long" : "short";
  const ld = l.nearestPoolDistanceAtr ?? Infinity;
  const sd = s.nearestPoolDistanceAtr ?? Infinity;
  return ld <= sd ? "long" : "short";
}

function Tiles({ snap }: { snap: SymbolSnapshot }) {
  const focus = focusSide(snap);
  const tiles: { key: string; label: string; tip?: string; value: string; sub?: string; hot?: boolean }[] = [
    { key: "close", label: "Last close", value: px(snap.lastClose), sub: sweepDate(snap.asOf) },
    {
      key: "pb",
      label: "Pool below",
      tip: TIP.poolBelow,
      value: px(snap.long.nearestPool?.price),
      sub:
        snap.long.nearestPoolDistanceAtr !== null
          ? `${snap.long.nearestPoolDistanceAtr.toFixed(2)} ATR away · ${snap.long.nearestPool?.type === "prior_week" ? "low of the prior week" : "swing low"}`
          : "none",
      hot: focus === "long",
    },
    {
      key: "fl",
      label: "Floor",
      tip: TIP.floor,
      value: px(snap.long.floor),
      sub: `${snap.params.sweepDepthAtr} ATR below the pool`,
    },
    {
      key: "pa",
      label: "Pool above",
      tip: TIP.poolAbove,
      value: px(snap.short.nearestPool?.price),
      sub:
        snap.short.nearestPoolDistanceAtr !== null
          ? `${snap.short.nearestPoolDistanceAtr.toFixed(2)} ATR away · ${snap.short.nearestPool?.type === "prior_week" ? "high of the prior week" : "swing high"}`
          : "none",
      hot: focus === "short",
    },
    {
      key: "cl",
      label: "Ceiling",
      tip: TIP.ceiling,
      value: px(snap.short.floor),
      sub: `${snap.params.sweepDepthAtr} ATR above the pool`,
    },
    {
      key: "atr",
      label: "ATR(14)",
      tip: TIP.atr,
      value: px(snap.atr),
      sub: `${((snap.atr / snap.lastClose) * 100).toFixed(1)}% of price`,
    },
  ];
  return (
    <div className="sweep-tiles">
      {tiles.map((t) => (
        <div key={t.key} className={`sweep-tile ${t.hot ? "hot" : ""}`}>
          <span className="sweep-tile-label">
            {t.label}
            {t.tip && <InfoTip text={t.tip} floating />}
          </span>
          <b className="sweep-tile-value">{t.value}</b>
          {t.sub && <span className="sweep-tile-sub">{t.sub}</span>}
          {t.hot && <span className="sweep-tile-flag">Closest step</span>}
        </div>
      ))}
    </div>
  );
}

function Checklist({ side, snap }: { side: SideSnapshot; snap: SymbolSnapshot }) {
  const failed = side.setup && side.setup.outcome === "failed" ? side.setup : null;
  return (
    <div className={`sweep-check ${side.side}`}>
      <h4>
        {side.side === "long" ? "Long (buy)" : "Short (sell short)"}
        <span className="sweep-check-state">
          Step {side.step} of 4 · {STATE_TEXT[side.state]}
        </span>
      </h4>
      {failed && (
        <p className="sweep-failnote">
          The last setup failed on {sweepDate(failed.failDate ?? snap.asOf)} at step {failed.failedStep}.{" "}
          {failed.failReason ? FAIL_TEXT[failed.failReason] : ""}
        </p>
      )}
      {side.dataError && <p className="sweep-failnote">{side.dataError}</p>}
      <ol>
        {side.checklist.map((c) => (
          <li key={c.step} className={`sweep-step st-${c.status.replace(" ", "-")}`}>
            <div className="sweep-step-head">
              <span className="sweep-step-num">{c.step}</span>
              <b>{c.title}</b>
              <InfoTip text={STEP_TIPS[c.step]} floating />
              <span className={`sweep-pill st-${c.status.replace(" ", "-")}`}>{STATUS_LABEL[c.status]}</span>
            </div>
            <p>{c.detail}</p>
            {c.numbers.deadline && c.status === "now" && (
              <p className="sweep-step-deadline">Last day for this step: {sweepDate(c.numbers.deadline)}.</p>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function PlanTable({ snap }: { snap: SymbolSnapshot }) {
  const L = snap.long.plan;
  const S = snap.short.plan;
  const anyOpen = L.kind === "open_trade" || S.kind === "open_trade";
  const rows: { label: string; tip?: string; cell: (p: typeof L) => React.ReactNode }[] = [
    { label: "Plan type", cell: (p) => (p.kind === "open_trade" ? <b>Open trade</b> : "If a signal comes") },
    { label: "Entry", cell: (p) => px(p.entry) },
    { label: "Stop", cell: (p) => px(p.kind === "open_trade" ? (p.currentStop ?? p.stop) : p.stop) },
    { label: "1R (risk per share)", tip: TIP.oneR, cell: (p) => px(p.oneR) },
    { label: "Take half at", cell: (p) => (p.partial === null ? (p.kind === "open_trade" ? "done" : "—") : px(p.partial)) },
    {
      label: "Target",
      cell: (p) => (
        <>
          {px(p.target)}
          {p.targetType && (
            <small className="sweep-block">{p.targetType === "pool" ? "a pool" : "2R. No pool is near enough."}</small>
          )}
        </>
      ),
    },
    { label: "Other pools after the target", cell: (p) => (p.targets.length > 1 ? p.targets.slice(1, 4).map((t) => px(t)).join(", ") : "—") },
    { label: "Time stop", tip: TIP.timeStop, cell: (p) => sweepDate(p.timeStopDate) },
    ...(anyOpen
      ? [
          { label: "Sessions left", cell: (p: typeof L) => (p.daysLeft === null ? "—" : p.daysLeft) },
          {
            label: "Result now",
            cell: (p: typeof L) =>
              p.unrealizedR === null ? "—" : <span className={`sweep-r ${tone(p.unrealizedR)}`}>{signedR(p.unrealizedR)}</span>,
          },
        ]
      : []),
    {
      label: "Shares",
      cell: (p) =>
        p.shares === null ? "—" : (
          <>
            {p.shares.toLocaleString()}
            <small className="sweep-block">
              {money(p.account)} account, {pct(p.riskPct, 1)} risk
            </small>
          </>
        ),
    },
  ];
  return (
    <section className="sweep-panel">
      <h3>Trade plan</h3>
      <p className="sweep-note">
        These values are estimates until a signal comes. The real entry is the open after the signal day. Calculate the
        number of shares again from the real entry price.
      </p>
      <div className="sweep-scroll sweep-stack-box">
        <table className="mk-table sweep-table sweep-plan sweep-stack">
          <thead>
            <tr>
              <th />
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
                  {r.cell(L)}
                </td>
                <td className="num" data-label="Short">
                  {r.cell(S)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="sweep-note">
        Long entry: {L.entryBasis}
        <br />
        Short entry: {S.entryBasis}
      </p>
    </section>
  );
}

function SymbolBacktest({
  report,
  survivorship,
  selectedId,
  onSelect,
}: {
  report: SymbolBacktestReport;
  survivorship: string;
  selectedId: string | null;
  onSelect: (id: string | null, h: ChartHighlight | null) => void;
}) {
  const trades = [...report.long.trades, ...report.short.trades];
  const total = report.long.stats.trades + report.short.stats.trades;
  return (
    <section className="sweep-panel">
      <h3>How the strategy did on {report.symbol}</h3>
      <p className="sweep-note">
        The test uses the same rules on each day from {sweepDate(report.from)} to {sweepDate(report.to)}. Each fill costs{" "}
        {report.costs.slippageBps} basis points. A stop exit costs {report.costs.stopSlippageBps} basis points more.
        <InfoTip text={TIP.basisPoint} floating />
      </p>
      <div className="sweep-warn">
        <p>
          <b>Small sample.</b> {report.symbol} has {total} trade{total === 1 ? "" : "s"}. One stock cannot prove the strategy.
          Use the results for all stocks to decide.
        </p>
        <p>{survivorship}</p>
      </div>
      {report.verdict.length > 0 && (
        <div className="sweep-verdict">
          {report.verdict.map((v, i) => (
            <p key={i}>{v}</p>
          ))}
        </div>
      )}
      <StatsTable stats={{ long: report.long.stats, short: report.short.stats }} />
      <EquityRCurve trades={trades} />
      <FunnelRows funnel={{ long: report.long.funnel, short: report.short.funnel }} />
      <BaselinesTable
        stats={{ long: report.long.stats, short: report.short.stats }}
        baselines={{ long: report.baselines.long, short: report.baselines.short }}
        buyAndHold={report.baselines.buyAndHold}
      />
      <SplitTable
        title="Costs"
        note="A good result must stay good when the costs are two times larger."
        rows={[
          { label: "Before costs", long: report.long.statsGross, short: report.short.statsGross },
          { label: "Costs ×1", long: report.long.stats, short: report.short.stats },
          { label: "Costs ×2", long: report.long.statsCosts2x, short: report.short.statsCosts2x },
        ]}
      />
      <SplitTable
        title="Test period and trend"
        tip={TIP.inSample}
        note="We set the rules with data from 2016 to 2020. Data from 2021 and later is the fair test. For the trend, we compare the close on the signal day with the 200-day average."
        rows={[
          { label: "2016–2020 (in sample)", long: report.long.inSample, short: report.short.inSample },
          { label: "2021 and later (out of sample)", long: report.long.outOfSample, short: report.short.outOfSample },
          { label: "Close above the 200-day average", long: report.long.byTrend.above, short: report.short.byTrend.above },
          { label: "Close below the 200-day average", long: report.long.byTrend.below, short: report.short.byTrend.below },
        ]}
      />
      <ByYearTable byYear={{ long: report.long.byYear, short: report.short.byYear }} />
      <div className="sweep-sub">
        <h4>Trades</h4>
        <p className="sweep-note">Select a trade to show it on the chart. The chart shows only the last six months.</p>
        <TradeList
          trades={trades}
          selectedId={selectedId}
          onSelect={(t) =>
            selectedId === t.id
              ? onSelect(null, null)
              : onSelect(t.id, { side: t.side, entryDate: t.entryDate, exitDate: t.exitDate })
          }
        />
      </div>
    </section>
  );
}

export function DataNote({ note, snap }: { note: SweepDataNote; snap?: SymbolSnapshot | null }) {
  const p = snap?.params;
  return (
    <section className="sweep-datanote">
      <h4>About the data</h4>
      {note.text.map((t, i) => (
        <p key={i}>{t}</p>
      ))}
      <p>
        Source: {note.provider} ({note.feed}), {note.adjustment}. The history starts on {sweepDate(note.historyStart)}. The
        last bar is from {sweepDate(snap?.asOf ?? note.asOfSession)}.
      </p>
      {p && (
        <p>
          Settings: ATR uses {p.atrLen} days. The volume average uses {p.volAvgLen} days. MACD uses {p.macdFast},{" "}
          {p.macdSlow} and {p.macdSignal} days. A swing point needs {p.swingK} bars on each side. Pools come from the last{" "}
          {p.poolLookback} sessions{p.usePriorWeek ? " and the prior week" : ""}. The floor and the ceiling are{" "}
          {p.sweepDepthAtr} ATR past the pool. A displacement day needs a range of {p.dispRangeAtr} ATR and{" "}
          {p.dispRvol} times the average volume. The stop is {p.stopBufferAtr} ATR past the sweep. The time stop is{" "}
          {p.timeStopBars} sessions.
        </p>
      )}
    </section>
  );
}

export default function SymbolDetail({
  symbol,
  onBack,
  backLabel = "← Back to all stocks",
}: {
  symbol: string;
  onBack: () => void;
  backLabel?: string;
}) {
  const { data, error, loading, retry } = useSweepApi<SweepSymbolResponse>(`/api/sweep?symbol=${encodeURIComponent(symbol)}`);
  const [selected, setSelected] = useState<{ id: string | null; h: ChartHighlight | null }>({ id: null, h: null });

  const back = (
    <button className="sweep-back" onClick={onBack}>
      {backLabel}
    </button>
  );

  if (loading) {
    return (
      <div className="sweep-detail">
        {back}
        <p className="sweep-loading">Loading {symbol}. The first load can take some seconds.</p>
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="sweep-detail">
        {back}
        <div className="sweep-error" role="alert">
          <p>We could not load {symbol}.</p>
          {error && <p className="sweep-note">{error}</p>}
          <button className="sweep-btn" onClick={retry}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  const snap = data.snapshot;
  return (
    <div className="sweep-detail">
      {back}
      <header className="sweep-detail-head">
        <h2>
          {data.symbol} <span>{data.name}</span>
        </h2>
        <span className="sweep-cat">{data.category}</span>
      </header>

      {!snap ? (
        <div className="sweep-error" role="status">
          <p>We cannot check this stock today.</p>
          <p className="sweep-note">{data.errorReason ?? "The price data did not pass the checks."}</p>
        </div>
      ) : (
        <>
          <p className="sweep-headline">{snap.headline}</p>
          <Tiles snap={snap} />
          <section className="sweep-panel sweep-chart-panel">
            <h3>Last {snap.chartBars.length} sessions</h3>
            <SweepChart snap={snap} highlight={selected.h} />
          </section>
          <section className="sweep-panel">
            <h3>Checklist for {sweepDate(snap.nextSessionDate)}</h3>
            <p className="sweep-note">
              Each side needs all four steps in order. If a step fails, that side starts again at step 0. The MACD
              histogram is now {snap.macdHist.toFixed(2)}.
              <InfoTip text={TIP.macd} floating />
            </p>
            <div className="sweep-checks">
              <Checklist side={snap.long} snap={snap} />
              <Checklist side={snap.short} snap={snap} />
            </div>
          </section>
          <PlanTable snap={snap} />
        </>
      )}

      {data.backtest ? (
        <SymbolBacktest
          report={data.backtest}
          survivorship={data.dataNote.survivorship}
          selectedId={selected.id}
          onSelect={(id, h) => setSelected({ id, h })}
        />
      ) : (
        <section className="sweep-panel">
          <h3>Backtest</h3>
          <p className="sweep-empty">No backtest for this stock. The data did not pass the checks.</p>
        </section>
      )}

      <DataNote note={data.dataNote} snap={snap} />
    </div>
  );
}
