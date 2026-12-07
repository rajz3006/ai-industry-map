"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Marker, Side, SymbolSnapshot, Trade } from "@/lib/sweep/types";
import { px, shareCount, sweepDate } from "./format";

/** A trade to shade on the chart (from the backtest trade list). */
export interface ChartHighlight {
  side: Side;
  entryDate: string;
  exitDate: string | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function niceStep(range: number, target: number): number {
  const raw = range / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const nice = norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10;
  return nice * mag;
}

interface Level {
  key: string;
  price: number;
  x1: number;
  cls: string;
  label: string;
}

/**
 * The symbol chart: one SVG, two panes on one date axis. Price pane: candles, 200-day line,
 * unswept pools, sweep zones, step letters, open-trade levels and the last-price tag. Volume
 * pane: bars plus the displacement-volume line. Colors come from CSS variables, so the chart
 * follows the app's light/dark theme. All values come from the snapshot.
 */
export default function SweepChart({ snap, highlight }: { snap: SymbolSnapshot; highlight?: ChartHighlight | null }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  const [hover, setHover] = useState<number | null>(null);
  // Sweeps that failed before a displacement (step 2) are common and crowd the chart. Hidden by default.
  const [showEarlyFails, setShowEarlyFails] = useState(false);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const bars = snap.chartBars;
  const n = bars.length;
  const narrow = width < 560;

  const layout = useMemo(() => {
    const padL = 4;
    const axisW = narrow ? 50 : 62;
    const plotW = Math.max(50, width - padL - axisW);
    const priceTop = 12;
    // Phones get a taller price pane: the plot is narrow, so height keeps the candles readable.
    const priceH = narrow ? 320 : 330;
    const priceBottom = priceTop + priceH;
    const volTop = priceBottom + 10;
    const volH = narrow ? 64 : 78;
    const volBottom = volTop + volH;
    const height = volBottom + 20;
    return { padL, axisW, plotW, priceTop, priceH, priceBottom, volTop, volH, volBottom, height };
  }, [width, narrow]);

  const model = useMemo(() => {
    const { padL, plotW, priceTop, priceH, volTop, volH, volBottom } = layout;
    const LABEL_GAP = 12;
    const idxByDate = new Map<string, number>();
    bars.forEach((b, i) => idxByDate.set(b.date, i));
    const step = plotW / Math.max(1, n);
    const xc = (i: number) => padL + step * (i + 0.5);
    const xOf = (date: string | null | undefined) => {
      if (!date) return padL;
      const i = idxByDate.get(date);
      if (i !== undefined) return xc(i);
      return n > 0 && date < bars[0].date ? padL : padL + plotW;
    };

    // Price domain: candles first; levels may widen it.
    let lo = Infinity;
    let hi = -Infinity;
    for (const b of bars) {
      lo = Math.min(lo, b.low);
      hi = Math.max(hi, b.high);
    }
    if (!Number.isFinite(lo)) {
      lo = 0;
      hi = 1;
    }
    const candleRange = Math.max(hi - lo, 1e-6);
    const extend = (v: number | null | undefined, cap = Infinity) => {
      if (v === null || v === undefined || !Number.isFinite(v)) return;
      lo = Math.min(lo, Math.max(v, lo - cap));
      hi = Math.max(hi, Math.min(v, hi + cap));
    };

    const pools = snap.pools;
    for (const p of pools) extend(p.price);
    const longZone =
      snap.long.nearestPool && snap.long.floor !== null && pools.some((p) => p.side === "long" && p.nearest)
        ? { top: snap.long.nearestPool.price, bottom: snap.long.floor, x1: xOf(snap.long.nearestPool.formedDate) }
        : null;
    const shortZone =
      snap.short.nearestPool && snap.short.floor !== null && pools.some((p) => p.side === "short" && p.nearest)
        ? { top: snap.short.floor, bottom: snap.short.nearestPool.price, x1: xOf(snap.short.nearestPool.formedDate) }
        : null;
    if (longZone) extend(longZone.bottom);
    if (shortZone) extend(shortZone.top);

    const trades: Trade[] = [snap.long.openTrade, snap.short.openTrade].filter((t): t is Trade => !!t);
    const levels: Level[] = [];
    for (const t of trades) {
      const x1 = xOf(t.entryDate);
      const stop = t.currentStop ?? t.stop;
      const atEntry = Math.abs(stop - t.entry) < 0.005; // after the partial the stop moves to the entry
      levels.push({
        key: `${t.id}-e`,
        price: t.entry,
        x1,
        cls: "sweep-lv-entry",
        label: atEntry ? `entry and stop ${px(t.entry)}` : `entry ${px(t.entry)}`,
      });
      if (!atEntry) levels.push({ key: `${t.id}-s`, price: stop, x1, cls: "sweep-lv-stop", label: `stop ${px(stop)}` });
      levels.push({ key: `${t.id}-t`, price: t.target, x1, cls: "sweep-lv-target", label: `target ${px(t.target)}` });
      if (!t.partialDone) {
        levels.push({ key: `${t.id}-r`, price: t.partialLevel, x1, cls: "sweep-lv-oner", label: `take half ${px(t.partialLevel)}` });
      }
      for (const l of levels) extend(l.price);
    }
    // The 200-day line may sit far from price: let it widen the scale by at most half the candle range.
    for (const p of snap.sma200Series) extend(p.value, candleRange * 0.5);

    const pad = (hi - lo) * 0.08;
    lo -= pad;
    hi += pad;
    const yP = (v: number) => priceTop + ((hi - v) / (hi - lo)) * priceH;

    let vMax = 0;
    for (const b of bars) vMax = Math.max(vMax, b.volume);
    for (const p of snap.volThresholdSeries) if (p.value !== null) vMax = Math.max(vMax, p.value);
    vMax = vMax > 0 ? vMax * 1.08 : 1;
    const yV = (v: number) => volTop + volH - (v / vMax) * volH;

    const tickStep = niceStep(hi - lo, narrow ? 4 : 6);
    const ticks: number[] = [];
    for (let v = Math.ceil(lo / tickStep) * tickStep; v <= hi; v += tickStep) ticks.push(v);

    const months: { x: number; label: string }[] = [];
    let lastX = -Infinity;
    bars.forEach((b, i) => {
      const m = Number(b.date.slice(5, 7));
      if (i === 0 || b.date.slice(0, 7) !== bars[i - 1].date.slice(0, 7)) {
        const x = xc(i);
        if (x - lastX < (narrow ? 30 : 26)) return;
        lastX = x;
        months.push({ x, label: m === 1 ? `${MONTHS[0]} ${b.date.slice(2, 4)}` : MONTHS[m - 1] });
      }
    });

    // Letters: stack per bar and side. A failed setup's last letter in the window carries "✕step".
    const lastOfFailed = new Map<string, Marker>();
    for (const m of snap.markers) if (m.failed) lastOfFailed.set(m.setupId, m);
    const stackCount = new Map<string, number>();
    const isEarlyFail = (m: Marker) => m.failed !== undefined && m.failed <= 2;
    const hiddenEarly = new Set(snap.markers.filter((m) => isEarlyFail(m) && idxByDate.has(m.date)).map((m) => m.setupId));
    const letters = snap.markers
      .filter((m) => idxByDate.has(m.date) && (showEarlyFails || !isEarlyFail(m)))
      .map((m) => {
        const i = idxByDate.get(m.date)!;
        const k = `${i}-${m.side}`;
        const level = stackCount.get(k) ?? 0;
        stackCount.set(k, level + 1);
        const b = bars[i];
        const y = m.side === "long" ? yP(b.low) + 12 + level * 10 : yP(b.high) - 5 - level * 10;
        const failTag = m.failed && lastOfFailed.get(m.setupId) === m ? `✕${m.failed}` : "";
        return { m, x: xc(i), y, text: `${m.letter}${failTag}` };
      });
    const earlyFailCount = hiddenEarly.size;

    const smaPath = snap.sma200Series
      .map((p, i) => (p.value === null ? null : `${xc(i).toFixed(1)},${yP(p.value).toFixed(1)}`))
      .reduce<string[][]>((acc, pt) => {
        if (pt === null) acc.push([]);
        else acc[acc.length - 1].push(pt);
        return acc;
      }, [[]])
      .filter((seg) => seg.length > 1)
      .map((seg) => `M${seg.join("L")}`)
      .join(" ");

    const volPath = snap.volThresholdSeries
      .map((p, i) => (p.value === null ? null : `${xc(i).toFixed(1)},${yV(p.value).toFixed(1)}`))
      .reduce<string[][]>((acc, pt) => {
        if (pt === null) acc.push([]);
        else acc[acc.length - 1].push(pt);
        return acc;
      }, [[]])
      .filter((seg) => seg.length > 1)
      .map((seg) => `M${seg.join("L")}`)
      .join(" ");

    const hl =
      highlight && n > 0
        ? (() => {
            const first = bars[0].date;
            const last = bars[n - 1].date;
            const exit = highlight.exitDate ?? last;
            if (exit < first || highlight.entryDate > last) return null;
            const a = idxByDate.get(highlight.entryDate) ?? 0;
            const z = idxByDate.get(exit) ?? n - 1;
            return { x: padL + step * a, w: step * (z - a + 1) };
          })()
        : null;

    // Line labels: one column at the right edge. Labels that would overlap move apart (at least
    // LABEL_GAP px), so a stop, a pool and an entry at close prices stay readable on a phone.
    const labels: { key: string; y: number; text: string; cls: string }[] = [];
    for (const p of pools) {
      // A trade level at the same price already names it. On phones only the nearest pools get a label.
      if (levels.some((l) => Math.abs(l.price - p.price) < 0.01)) continue;
      if (!p.nearest && narrow) continue;
      const y = yP(p.price);
      const below = p.side === "long";
      labels.push({
        key: `pool-${p.side}-${p.price}-${p.formedDate}`,
        y: below ? y + 11 : y - 4,
        text: p.nearest
          ? `${below ? "pool below" : "pool above"} ${px(p.price)}`
          : `${px(p.price)} ${p.type === "swing" ? "swing" : "prior week"}`,
        cls: `sweep-pool ${p.side} ${p.nearest ? "nearest" : ""}`,
      });
    }
    for (const l of levels) labels.push({ key: `lv-${l.key}`, y: yP(l.price) - 4, text: l.label, cls: `sweep-lv ${l.cls}` });
    labels.sort((a, b) => a.y - b.y);
    const minY = priceTop + 10;
    const maxY = priceTop + priceH - 3;
    for (let i = 0; i < labels.length; i++) {
      const prev = i > 0 ? labels[i - 1].y + LABEL_GAP : minY;
      labels[i].y = Math.max(labels[i].y, prev);
    }
    for (let i = labels.length - 1; i >= 0; i--) {
      const next = i < labels.length - 1 ? labels[i + 1].y - LABEL_GAP : maxY;
      labels[i].y = Math.min(labels[i].y, next);
    }

    return { step, xc, xOf, yP, yV, ticks, months, letters, earlyFailCount, smaPath, volPath, longZone, shortZone, levels, labels, hl, volBottom };
  }, [bars, n, snap, layout, narrow, highlight, showEarlyFails]);

  const { padL, plotW, priceTop, priceH, priceBottom, volTop, volH, volBottom, height } = layout;
  const { step, xc, xOf, yP, yV } = model;
  const bodyW = Math.max(1, Math.min(step * 0.66, 11));
  const right = padL + plotW;
  const shown = hover !== null && hover >= 0 && hover < n ? bars[hover] : bars[n - 1];
  const shownIdx = hover !== null && hover >= 0 && hover < n ? hover : n - 1;
  const shownSma = snap.sma200Series[shownIdx]?.value ?? null;

  function onMove(e: React.PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * width;
    const i = Math.floor((x - padL) / step);
    setHover(i >= 0 && i < n ? i : null);
  }

  if (n === 0) return <p className="sweep-empty">No price bars to draw.</p>;

  return (
    <div className="sweep-chart" ref={boxRef}>
      <p className="sweep-chart-readout" aria-live="off">
        <b>{sweepDate(shown.date)}</b> · Open {px(shown.open)} · High {px(shown.high)} · Low {px(shown.low)} · Close{" "}
        <b>{px(shown.close)}</b> · Volume {shareCount(shown.volume)}
        {shownSma !== null && <> · 200-day average {px(shownSma)}</>}
      </p>
      <svg
        className="sweep-chart-svg"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${snap.symbol} daily chart for the last ${n} sessions, with volume`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <clipPath id={`sweep-clip-${snap.symbol}`}>
            <rect x={padL} y={priceTop} width={plotW} height={priceH} />
          </clipPath>
        </defs>

        {/* grid + price axis */}
        {model.ticks.map((t) => (
          <g key={t}>
            <line className="sweep-grid" x1={padL} x2={right} y1={yP(t)} y2={yP(t)} />
            <text className="sweep-axis" x={right + 6} y={yP(t) + 3.5}>
              {px(t, t >= 1000 ? 0 : 2)}
            </text>
          </g>
        ))}
        {model.months.map((m) => (
          <g key={`${m.x}-${m.label}`}>
            <line className="sweep-grid" x1={m.x} x2={m.x} y1={priceTop} y2={volBottom} />
            <text className="sweep-axis" x={m.x + 3} y={volBottom + 14}>
              {m.label}
            </text>
          </g>
        ))}

        {model.hl && (
          <rect className="sweep-hl" x={model.hl.x} y={priceTop} width={model.hl.w} height={volBottom - priceTop} />
        )}

        <g clipPath={`url(#sweep-clip-${snap.symbol})`}>
          {/* sweep zones */}
          {model.longZone && (
            <rect
              className="sweep-zone-long"
              x={model.longZone.x1}
              width={right - model.longZone.x1}
              y={yP(model.longZone.top)}
              height={Math.max(1, yP(model.longZone.bottom) - yP(model.longZone.top))}
            />
          )}
          {model.shortZone && (
            <rect
              className="sweep-zone-short"
              x={model.shortZone.x1}
              width={right - model.shortZone.x1}
              y={yP(model.shortZone.top)}
              height={Math.max(1, yP(model.shortZone.bottom) - yP(model.shortZone.top))}
            />
          )}

          {/* 200-day line */}
          {model.smaPath && <path className="sweep-sma" d={model.smaPath} />}

          {/* pools */}
          {snap.pools.map((p) => {
            const x1 = xOf(p.formedDate);
            const y = yP(p.price);
            return (
              <g key={`${p.side}-${p.price}-${p.formedDate}`} className={`sweep-pool ${p.side} ${p.nearest ? "nearest" : ""}`}>
                <line x1={x1} x2={right} y1={y} y2={y} />
                <circle cx={x1} cy={y} r={2} />
              </g>
            );
          })}

          {/* open-trade levels */}
          {model.levels.map((l) => (
            <g key={l.key} className={`sweep-lv ${l.cls}`}>
              <line x1={l.x1} x2={right} y1={yP(l.price)} y2={yP(l.price)} />
            </g>
          ))}

          {/* candles */}
          {bars.map((b, i) => {
            const up = b.close >= b.open;
            const x = xc(i);
            const yo = yP(b.open);
            const ycl = yP(b.close);
            return (
              <g key={b.date} className={up ? "sweep-up" : "sweep-down"}>
                <line className="sweep-wick" x1={x} x2={x} y1={yP(b.high)} y2={yP(b.low)} />
                <rect x={x - bodyW / 2} y={Math.min(yo, ycl)} width={bodyW} height={Math.max(1, Math.abs(ycl - yo))} />
              </g>
            );
          })}

          {/* step letters */}
          {model.letters.map(({ m, x, y, text }) => (
            <text
              key={`${m.setupId}-${m.letter}-${m.date}`}
              className={`sweep-letter ${m.failed ? "failed" : m.side}`}
              x={x}
              y={y}
              textAnchor="middle"
            >
              <title>
                {`${m.side === "long" ? "Long" : "Short"} ${m.letter} on ${sweepDate(m.date)}${m.failed ? `. This setup failed at step ${m.failed}.` : ""}`}
              </title>
              {text}
            </text>
          ))}

          {/* line labels, drawn last so they sit on top of the candles */}
          {model.labels.map((l) => (
            <g key={l.key} className={l.cls}>
              <text x={right - 4} y={l.y} textAnchor="end">
                {l.text}
              </text>
            </g>
          ))}
        </g>

        {/* volume pane */}
        <line className="sweep-pane-line" x1={padL} x2={right} y1={volTop - 5} y2={volTop - 5} />
        {bars.map((b, i) => {
          const up = b.close >= b.open;
          const y = yV(b.volume);
          return (
            <rect
              key={`v-${b.date}`}
              className={`sweep-vol ${up ? "sweep-up" : "sweep-down"}`}
              x={xc(i) - bodyW / 2}
              y={y}
              width={bodyW}
              height={Math.max(0.5, volTop + volH - y)}
            />
          );
        })}
        {model.volPath && <path className="sweep-volline" d={model.volPath} />}
        <text className="sweep-axis" x={right + 6} y={volTop + 9}>
          Vol
        </text>

        {/* hover guide */}
        {hover !== null && hover >= 0 && hover < n && (
          <line className="sweep-guide" x1={xc(hover)} x2={xc(hover)} y1={priceTop} y2={volBottom} />
        )}

        {/* last price tag */}
        <g className="sweep-last">
          <line x1={xc(n - 1)} x2={right} y1={yP(snap.lastClose)} y2={yP(snap.lastClose)} />
          <rect x={right + 1} y={yP(snap.lastClose) - 8} width={layout.axisW - 2} height={16} rx={2} />
          <text x={right + 5} y={yP(snap.lastClose) + 4}>
            {px(snap.lastClose, snap.lastClose >= 1000 ? 1 : 2)}
          </text>
        </g>
        <line className="sweep-pane-line" x1={padL} x2={right} y1={priceBottom} y2={priceBottom} />
      </svg>

      {model.earlyFailCount > 0 && (
        <label className="sweep-toggle">
          <input type="checkbox" checked={showEarlyFails} onChange={(e) => setShowEarlyFails(e.target.checked)} />
          <span>
            Show the sweeps that failed before step 2 ({model.earlyFailCount} on this chart)
          </span>
        </label>
      )}
      <ul className="sweep-legend" aria-label="Chart legend">
        <li>
          <i className="sw sweep-up-sw" /> Up day <i className="sw sweep-down-sw" /> Down day
        </li>
        <li>
          <i className="ln sweep-sma-sw" /> 200-day average
        </li>
        <li>
          <i className="ln dash sweep-vol-sw" /> Volume needed for step 2
        </li>
        <li>
          <i className="ln sweep-pool-long-sw" /> Pool below (long)
        </li>
        <li>
          <i className="ln sweep-pool-short-sw" /> Pool above (short)
        </li>
        <li>
          <i className="sw sweep-zone-long-sw" /> Long sweep zone (pool to floor)
        </li>
        <li>
          <i className="sw sweep-zone-short-sw" /> Short sweep zone (pool to ceiling)
        </li>
        <li className="sweep-legend-letters">
          <b>S</b> sweep · <b>D</b> displacement · <b>H</b> hold · <b>M</b> momentum · <b>E</b> entry · <b>T</b> target ·{" "}
          <b>X</b> stop · <b>B</b> breakeven · <b>Z</b> time exit
        </li>
        <li>
          Long letters are below the bar. Short letters are above the bar. A grey letter is part of a failed setup.
          &ldquo;✕2&rdquo; means that the setup failed at step 2.
        </li>
        {(snap.long.openTrade || snap.short.openTrade) && (
          <li>
            <i className="ln sweep-lv-entry-sw" /> Entry <i className="ln dash sweep-lv-stop-sw" /> Stop{" "}
            <i className="ln sweep-lv-target-sw" /> Target <i className="ln dash sweep-lv-oner-sw" /> Take half (1R)
          </li>
        )}
      </ul>
    </div>
  );
}
