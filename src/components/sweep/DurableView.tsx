"use client";

import type { DurableViewResponse } from "@/lib/durable/apiTypes";
import type { DurableMode } from "@/lib/durable/config";
import { useSweepApi } from "./useSweepApi";
import { money, px, signedPct, sweepDate, tone } from "./format";

// "Durable rotation" view (admin only): the paper bot that runs rule F1 once a day after the close.
// Every number comes from GET /api/durable; nothing here computes strategy values.

const MODE_LABEL: Record<DurableMode, { text: string; cls: string }> = {
  off: { text: "Off", cls: "nodata" },
  "dry-run": { text: "Test", cls: "wait" },
  paper: { text: "Paper", cls: "trade" },
};

const REASON: Record<string, string> = {
  withdraw: "take money out",
  trail: "stop",
  list: "left the list",
  extra: "too many positions",
  swap: "replaced",
  signal: "new signal",
  fund: "money for a buy",
  rebalance: "monthly rebalance",
  add: "cash into the list holding",
};

const SIGNAL_ACTION: Record<string, string> = {
  buy: "Buy at the next open",
  held: "Already held",
  full: "Not bought: all places are full and no position is at a loss",
  "no-money": "Not bought: no money",
};

function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function shares(v: number): string {
  return v.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

function runTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }) + " ET";
}

export default function DurableView() {
  const { data, error, loading, retry } = useSweepApi<DurableViewResponse>("/api/durable");

  if (loading) return <p className="sweep-loading">Loading the bot.</p>;
  if (error || !data) {
    return (
      <div className="sweep-error" role="alert">
        <p>We could not load the bot.</p>
        {error && <p className="sweep-note">{error}</p>}
        <button className="sweep-btn" onClick={retry}>
          Try again
        </button>
      </div>
    );
  }

  const rec = data.record;
  const snap = rec?.snapshot ?? null;
  const mode = MODE_LABEL[data.mode];
  const last = data.runs[0] ?? null;
  const total = snap ? snap.equity + snap.bank : null;
  const reviewDue = data.listReviewDue <= new Date().toISOString().slice(0, 10);
  const check = data.accountCheck;

  return (
    <div className="durable">
      <div className="sweep-intro">
        <p>
          This bot uses rule F1 on a paper account. It has {data.slots} places for signal positions of 20% each. A signal is a
          sweep and a strong day on a stock of the list. The bot buys at the next open. It sells a position when the close is{" "}
          {Math.round(data.trailPct * 100)}% below its highest close. Money that is not in a signal position stays in an equal
          part of each list stock (the list holding). At the end of each year, the bot takes out the money above{" "}
          {money(data.startCapital)}.
        </p>
        <p>The bot runs once each market day after the close. The orders go to the next open. This is not investment advice.</p>
      </div>

      <div className="durable-status">
        <span className={`sweep-flag ${mode.cls}`}>Mode: {mode.text}</span>
        {data.mode === "paper" && !data.paperEndpoint && <span className="sweep-flag short">The trading URL is not the paper URL</span>}
        <span className="sweep-note">
          Account: <b>{check?.accountNumber ?? rec?.accountNumber ?? "—"}</b>
          {data.expectedAccount ? <> (expected {data.expectedAccount})</> : <> (DURABLE_ALPACA_ACCOUNT is not set)</>}
          {check && !check.ok && <b className="durable-bad"> · account check failed on {runTime(check.at)}</b>}
        </span>
        {rec && data.recordMode !== data.mode && (
          <span className="sweep-note">This shows the {data.recordMode === "paper" ? "paper" : "test"} record.</span>
        )}
      </div>

      {last && (
        <div className={last.status === "error" || last.status === "refused" ? "sweep-warn" : "sweep-verdict"}>
          <p>
            Last run: <b>{runTime(last.at)}</b> · {last.status} · {last.message}
          </p>
        </div>
      )}

      {!snap ? (
        <p className="sweep-empty">The bot has not run yet. The first run is after the next close.</p>
      ) : (
        <>
          <div className="sweep-tiles">
            <div className="sweep-tile">
              <span className="sweep-tile-label">Trading account</span>
              <span className="sweep-tile-value">{usd(snap.equity)}</span>
              <span className="sweep-tile-sub">at the close of {sweepDate(snap.session)}</span>
            </div>
            <div className="sweep-tile">
              <span className="sweep-tile-label">Money taken out</span>
              <span className="sweep-tile-value">{usd(snap.bank)}</span>
              <span className="sweep-tile-sub">
                {snap.pendingWithdrawal > 0 ? `${usd(snap.pendingWithdrawal)} more at the next open` : "kept in the account as cash"}
              </span>
            </div>
            <div className="sweep-tile">
              <span className="sweep-tile-label">Total</span>
              <span className={`sweep-tile-value sweep-r ${tone((total ?? 0) - data.startCapital)}`}>{usd(total)}</span>
              <span className="sweep-tile-sub">start {money(data.startCapital)}</span>
            </div>
            <div className="sweep-tile">
              <span className="sweep-tile-label">Cash</span>
              <span className="sweep-tile-value">{usd(snap.cash)}</span>
              <span className="sweep-tile-sub">goes into the list holding at the next open</span>
            </div>
          </div>

          <section className="sweep-panel">
            <h3>
              Signal positions ({snap.positions.length} of {data.slots})
            </h3>
            {snap.positions.length === 0 ? (
              <p className="sweep-empty">No signal positions.</p>
            ) : (
              <div className="sweep-scroll">
                <table className="mk-table sweep-table durable-table">
                  <thead>
                    <tr>
                      <th>Stock</th>
                      <th>Bought</th>
                      <th className="num">Price paid</th>
                      <th className="num">Close</th>
                      <th className="num">Gain</th>
                      <th className="num sweep-hide-sm">Highest close</th>
                      <th className="num">Stop</th>
                      <th className="num">To stop</th>
                      <th className="num sweep-hide-sm">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snap.positions.map((p) => (
                      <tr key={p.symbol}>
                        <td>
                          <b className="sweep-sym">{p.symbol}</b>
                          {p.stopHit && <small className="sweep-block durable-bad">Stop hit: sell at the next open</small>}
                        </td>
                        <td>{sweepDate(p.entryDate, true)}</td>
                        <td className="num">{px(p.fill)}</td>
                        <td className="num">{px(p.close)}</td>
                        <td className={`num sweep-r ${tone(p.gain)}`}>{signedPct(p.gain * 100)}</td>
                        <td className="num sweep-hide-sm">{px(p.maxClose)}</td>
                        <td className="num">{px(p.stop)}</td>
                        <td className="num">{signedPct(-p.toStop * 100)}</td>
                        <td className="num sweep-hide-sm">{usd(p.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="sweep-note">Stop = 80% of the highest close. &ldquo;To stop&rdquo; is how far the close can fall before the stop.</p>
          </section>

          <section className="sweep-panel">
            <h3>Orders for the open of {sweepDate(snap.nextSession)}</h3>
            {snap.orders.length === 0 ? (
              <p className="sweep-empty">No orders.</p>
            ) : (
              <div className="sweep-scroll">
                <table className="mk-table sweep-table durable-table">
                  <thead>
                    <tr>
                      <th>Stock</th>
                      <th>Order</th>
                      <th className="num">Size</th>
                      <th className="sweep-hide-sm">Why</th>
                      <th>Sent</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snap.orders.map((o) => {
                      const sub = snap.submitted.find((s) => s.symbol === o.symbol);
                      return (
                        <tr key={o.symbol}>
                          <td>
                            <b className="sweep-sym">{o.symbol}</b>
                          </td>
                          <td className={o.side === "buy" ? "sweep-r up" : "sweep-r down"}>{o.side === "buy" ? "Buy" : "Sell"}</td>
                          <td className="num">{o.side === "buy" ? usd(o.notional) : `${shares(o.qty)} sh`}</td>
                          <td className="sweep-hide-sm">{o.reasons.map((r) => REASON[r] ?? r).join(", ")}</td>
                          <td>
                            {sub?.result === "dry-run" ? "No (test)" : sub?.result === "sent" || sub?.result === "kept" ? "Yes" : sub?.result === "error" ? "Refused" : "No (under $1)"}
                            {sub?.note && <small className="sweep-block sweep-muted">{sub.note}</small>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="sweep-note">Market orders for the open. Buys are in dollars, sells in shares. The real prices show after the next run.</p>
          </section>

          <section className="sweep-panel">
            <h3>Signals on {sweepDate(snap.session)}</h3>
            {snap.signals.length === 0 ? (
              <p className="sweep-empty">No signals on the list stocks today.</p>
            ) : (
              <ul className="durable-list">
                {snap.signals.map((s) => (
                  <li key={s.symbol}>
                    <b>{s.symbol}</b> · {SIGNAL_ACTION[s.action]} · risk {s.riskAtr.toFixed(2)} ATR · volume {s.dispRvol.toFixed(1)}× average
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="sweep-panel">
            <h3>List holding ({snap.core.length} stocks)</h3>
            {snap.core.length === 0 ? (
              <p className="sweep-empty">Nothing yet.</p>
            ) : (
              <div className="durable-core">
                {snap.core.map((c) => (
                  <span key={c.symbol} className="durable-chip">
                    <b>{c.symbol}</b> {usd(c.value)}
                  </span>
                ))}
              </div>
            )}
          </section>

          {snap.log.length > 0 && (
            <section className="sweep-panel">
              <h3>Notes from the last run</h3>
              <ul className="durable-list">
                {snap.log.map((l, i) => (
                  <li key={i}>
                    {sweepDate(l.date, true)}: {l.text}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <section className="sweep-panel">
        <h3>The list ({data.list.length} stocks)</h3>
        <p className="sweep-note">
          Durable earners from the balance-sheet screen. Screen the list again by <b>{sweepDate(data.listReviewDue)}</b>, when
          the new annual reports are out.
          {reviewDue && <b className="durable-bad"> The review date has passed.</b>}
        </p>
        <div className="durable-core">
          {data.list.map((s) => (
            <span key={s} className="durable-chip">
              {s}
            </span>
          ))}
        </div>
      </section>

      {data.runs.length > 0 && (
        <section className="sweep-panel">
          <h3>Runs</h3>
          <div className="sweep-scroll">
            <table className="mk-table sweep-table durable-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Status</th>
                  <th className="sweep-hide-sm">Message</th>
                  <th className="num">Account</th>
                </tr>
              </thead>
              <tbody>
                {data.runs.map((r, i) => (
                  <tr key={i}>
                    <td>{runTime(r.at)}</td>
                    <td className={r.status === "error" || r.status === "refused" ? "durable-bad" : ""}>{r.status}</td>
                    <td className="sweep-hide-sm">{r.message}</td>
                    <td className="num">{usd(r.equity)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
