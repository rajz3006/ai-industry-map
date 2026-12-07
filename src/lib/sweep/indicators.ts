// Indicator series for the sweep engine. Pure, aligned with the bars array (index t = bar t).
// NaN marks "not enough history yet". The engine only scans from params.scanStart, where every
// series is warm.

import type { SweepBar, SweepParams } from "./types.ts";

export interface SweepIndicators {
  /** Wilder ATR at bar t (includes bar t's true range). */
  atr: number[];
  /** atrPrev[t] = atr[t − 1]: known before bar t opens. Length n + 1 (the last entry is for the next session). */
  atrPrev: number[];
  /** avgVol[t] = mean volume of the volAvgLen sessions before t. Length n + 1. */
  avgVol: number[];
  /** MACD histogram on closes (EMAs with pandas adjust=False: first EMA value = first close). */
  hist: number[];
  /** Simple moving average of closes over smaLen sessions ending at t. */
  sma: number[];
}

export function trueRange(bars: SweepBar[]): number[] {
  return bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
}

/** Wilder ATR: seeded with the simple mean of the first `len` true ranges, then atr = (atr·(len−1) + tr) / len. */
export function wilderAtr(bars: SweepBar[], len: number): number[] {
  const tr = trueRange(bars);
  const out = new Array<number>(bars.length).fill(NaN);
  if (bars.length < len) return out;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += tr[i];
  let atr = sum / len;
  out[len - 1] = atr;
  for (let i = len; i < bars.length; i++) {
    atr = (atr * (len - 1) + tr[i]) / len;
    out[i] = atr;
  }
  return out;
}

/** EMA with pandas `ewm(span=n, adjust=False)`: ema[0] = x[0], ema[t] = α·x[t] + (1−α)·ema[t−1], α = 2/(n+1). */
export function emaAdjustFalse(values: number[], n: number): number[] {
  const alpha = 2 / (n + 1);
  const out = new Array<number>(values.length);
  let prev = NaN;
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[0] : alpha * values[i] + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

export function macdHistogram(closes: number[], fast: number, slow: number, signal: number): number[] {
  const ef = emaAdjustFalse(closes, fast);
  const es = emaAdjustFalse(closes, slow);
  const macd = closes.map((_, i) => ef[i] - es[i]);
  const sig = emaAdjustFalse(macd, signal);
  return macd.map((m, i) => m - sig[i]);
}

/** Rolling mean of the `len` values strictly before t, for t = 0..n (length n + 1). */
export function meanOfPrior(values: number[], len: number): number[] {
  const out = new Array<number>(values.length + 1).fill(NaN);
  let sum = 0;
  for (let t = 0; t <= values.length; t++) {
    if (t >= len) out[t] = sum / len;
    if (t < values.length) {
      sum += values[t];
      if (t - len >= 0) sum -= values[t - len];
    }
  }
  return out;
}

/** Simple moving average ending at t (inclusive). */
export function smaSeries(values: number[], len: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  let sum = 0;
  for (let t = 0; t < values.length; t++) {
    sum += values[t];
    if (t >= len) sum -= values[t - len];
    if (t >= len - 1) out[t] = sum / len;
  }
  return out;
}

export function computeSweepIndicators(bars: SweepBar[], params: SweepParams): SweepIndicators {
  const atr = wilderAtr(bars, params.atrLen);
  const atrPrev = [NaN, ...atr];
  const avgVol = meanOfPrior(
    bars.map((b) => b.volume),
    params.volAvgLen,
  );
  const closes = bars.map((b) => b.close);
  const hist = macdHistogram(closes, params.macdFast, params.macdSlow, params.macdSignal);
  const sma = smaSeries(closes, params.smaLen);
  return { atr, atrPrev, avgVol, hist, sma };
}
