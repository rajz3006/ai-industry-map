// Small display helpers for the Sweep Setups tab. Formatting only: every number comes from the
// API (src/lib/sweep/apiTypes.ts); nothing here computes strategy values.

import type { ExitReason, Side } from "@/lib/sweep/types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-04" → "Dec 4, 2026" (or "Dec 4" with `short`). */
export function sweepDate(date: string | null | undefined, short = false): string {
  if (!date) return "—";
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return date;
  return short ? `${MONTHS[m - 1]} ${d}` : `${MONTHS[m - 1]} ${d}, ${y}`;
}

export function px(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function signedR(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const s = v.toFixed(digits);
  if (Number(s) === 0) return `${(0).toFixed(digits)}R`;
  return `${v > 0 ? "+" : ""}${s}R`;
}

export function pct(v: number | null | undefined, digits = 0, fraction = true): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${(fraction ? v * 100 : v).toFixed(digits)}%`;
}

export function signedPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

export function money(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `$${Math.round(v).toLocaleString("en-US")}`;
}

export function shareCount(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}K`;
  return `${Math.round(v)}`;
}

/** "up" / "down" / "" class for an R or percent value. */
export function tone(v: number | null | undefined): "up" | "down" | "" {
  if (v === null || v === undefined || !Number.isFinite(v) || Math.abs(v) < 1e-9) return "";
  return v > 0 ? "up" : "down";
}

export const SIDE_LABEL: Record<Side, string> = { long: "Long (buy)", short: "Short (sell short)" };

export const EXIT_LABEL: Record<ExitReason, string> = {
  stop: "Stop",
  breakeven: "Breakeven",
  target: "Target",
  time: "Time stop",
};
