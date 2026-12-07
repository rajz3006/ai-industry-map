// Today's view of one symbol: state per side, checklist with exact numbers, trade plan, chart
// pools/markers/series and a plain-language headline. Built from the engine result and the bars
// only; the UI computes nothing. Text follows ASD-STE100: short sentences, active voice, plain words.

import { prepareSweep, runSweepEngine, type SweepContext } from "./engine.ts";
import { dayNumber, toPool, weekKey, type SideView, type ViewPool } from "./pools.ts";
import { DEFAULT_SWEEP_PARAMS } from "./types.ts";
import type {
  ChartPool,
  ChecklistStatus,
  ChecklistStep,
  EngineResult,
  Pool,
  SeriesPoint,
  Setup,
  Side,
  SidePlan,
  SideSnapshot,
  Step,
  SweepBar,
  SweepParams,
  SymbolSnapshot,
  Trade,
} from "./types.ts";

export interface SnapshotOptions {
  /** Paper account size for the plan's share count. Default 100,000. */
  account?: number;
  /** Date of the next session (the checklist numbers are for it). Default: the next weekday. */
  nextSessionDate?: string;
  /** Exchange sessions after the last bar, ascending (from a market calendar). Deadlines use them; past their end, weekdays. */
  futureSessionDates?: string[];
  /** Set when the bars failed the data checks: both sides report DATA_ERROR. */
  dataError?: string | null;
  /** Reuse an engine run / prepared context (must be for the same bars and params). */
  engine?: EngineResult;
  ctx?: SweepContext;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-09" → "Dec 9". */
export function shortDate(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

function fromDayNumber(dn: number): string {
  return new Date(dn * 86_400_000).toISOString().slice(0, 10);
}

/** Adds `k` weekdays (Mon–Fri) to a date. Holidays are not known here, so later dates are estimates. */
export function addWeekdays(date: string, k: number): string {
  let dn = dayNumber(date);
  let left = k;
  while (left > 0) {
    dn++;
    const dow = (dn + 4) % 7;
    if (dow !== 0 && dow !== 6) left--;
  }
  return fromDayNumber(dn);
}

const px = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "n/a" : v.toFixed(2));
function shares(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return `${Math.round(v)}`;
}

interface Words {
  side: Side;
  Side: string;
  below: string; // where this side's pools are
  low: string;
  floor: string;
  closeBeyond: string; // "above" (long) / "below" (short)
  zone: string; // "top" / "bottom"
  extreme: string; // "high" / "low" (the displacement extreme the momentum close must beat)
  rises: string; // MACD direction the side needs
  rise: string; // the same, after "must"
  lowest: string; // "lowest" (long) / "highest" (short): the sweep extreme
  extremest: string; // "highest" (long) / "lowest" (short): the price the momentum close must beat
  buy: string;
}

const WORDS: Record<Side, Words> = {
  long: {
    side: "long",
    Side: "Long",
    below: "below",
    low: "low",
    floor: "floor",
    closeBeyond: "above",
    zone: "top",
    extreme: "high",
    rises: "rises",
    rise: "rise",
    lowest: "lowest",
    extremest: "highest",
    buy: "Buy",
  },
  short: {
    side: "short",
    Side: "Short",
    below: "above",
    low: "high",
    floor: "ceiling",
    closeBeyond: "below",
    zone: "bottom",
    extreme: "low",
    rises: "falls",
    rise: "fall",
    lowest: "highest",
    extremest: "lowest",
    buy: "Sell short",
  },
};

const STEP_TITLES: Record<Step, string> = { 1: "Sweep", 2: "Displacement", 3: "Hold", 4: "Momentum" };

const FAIL_TEXT: Record<string, string> = {
  breakdown: "The price went past the {floor}. That move is not a sweep.",
  no_displacement: "No day passed the displacement checks in time.",
  hold_failed: "A close went back past the pool. The hold failed.",
  lost_level: "A close went back past the pool before the momentum signal.",
  expired: "The momentum signal did not come in time.",
  stale: "The signal came on a day that the scan had already passed. Nobody could trade it.",
};

export function buildSymbolSnapshot(
  symbol: string,
  bars: SweepBar[],
  params: SweepParams = DEFAULT_SWEEP_PARAMS,
  opts: SnapshotOptions = {},
): SymbolSnapshot {
  if (bars.length === 0) throw new Error("buildSymbolSnapshot: no bars");
  const n = bars.length;
  const last = bars[n - 1];
  const account = opts.account ?? 100_000;
  const future = (opts.futureSessionDates ?? []).filter((d) => d > last.date);
  const nextSessionDate = opts.nextSessionDate ?? future[0] ?? addWeekdays(last.date, 1);
  if (future.length === 0 || future[0] !== nextSessionDate) future.unshift(nextSessionDate);
  const dataError = opts.dataError ?? null;
  const ctx = opts.ctx ?? prepareSweep(bars, params);
  const { ind } = ctx;
  const engine: EngineResult | null = dataError ? null : (opts.engine ?? runSweepEngine(bars, params, ctx));

  const atr = ind.atr[n - 1];
  const avgVol = ind.avgVol[n];
  const hist = ind.hist[n - 1];
  const histPrev = n > 1 ? ind.hist[n - 2] : NaN;
  const macdDirection: "rising" | "falling" | "flat" = hist > histPrev ? "rising" : hist < histPrev ? "falling" : "flat";
  const minRange = params.dispRangeAtr * atr;
  const minVolume = params.dispRvol * avgVol;
  const nextWeek = weekKey(nextSessionDate);

  /** Session date for a bar index; past the last bar it is an estimate (weekdays from the next session). */
  const dateAt = (i: number): string => {
    if (i < n) return bars[i].date;
    const k = i - n;
    return k < future.length ? future[k] : addWeekdays(future[future.length - 1], k - future.length + 1);
  };

  const chartStart = Math.max(0, n - params.chartSessions);
  const chartBars = bars.slice(chartStart);

  function sideSnapshot(side: Side): { snap: SideSnapshot; pools: ViewPool[]; view: SideView } {
    const w = WORDS[side];
    const view = ctx.pools.view(side);
    const real = (v: number) => view.sign * v;
    const pools = dataError ? [] : ctx.pools.at(side, n, nextWeek);
    let nearestV: ViewPool | null = null;
    for (const p of pools) if (nearestV === null || p.v > nearestV.v) nearestV = p;
    const nearestPool: Pool | null = nearestV ? toPool(nearestV, view, bars) : null;
    const lastV = view.cl[n - 1];
    const nearestPoolDistanceAtr = nearestV ? (lastV - nearestV.v) / atr : null;
    const floorV = nearestV ? nearestV.v - params.sweepDepthAtr * atr : null;
    const floor = floorV === null ? null : real(floorV);

    const histNums = { macdHist: hist, macdDirection };
    const histText = `The MACD histogram is ${px(hist)}. ${macdDirection === "rising" ? "It is rising." : macdDirection === "falling" ? "It is falling." : "It is not changing."}`;
    const dispText = (level: number | null) =>
      `The day must close ${w.closeBeyond} ${px(level)}. The close must be in the ${w.zone} ${Math.round(params.closeZone * 100)}% of the day's range. ` +
      `The range must be at least ${minRange.toFixed(1)} points. The volume must be at least ${shares(minVolume)} shares. ` +
      `The close must be ${w.closeBeyond} the open.`;

    if (dataError) {
      return {
        view,
        pools,
        snap: {
          side,
          state: "DATA_ERROR",
          step: 0,
          dayOfWindow: null,
          windowLength: null,
          nextDeadline: null,
          nearestPool: null,
          nearestPoolDistanceAtr: null,
          floor: null,
          setup: null,
          checklist: [],
          plan: emptyPlan(account, params, "The data has an error. There is no plan."),
          openTrade: null,
          dataError,
        },
      };
    }

    const cur = (engine as EngineResult).current[side];
    const state = cur.state as SideSnapshot["state"];
    let setup: Setup | null = cur.setup;
    const openTrade: Trade | null = cur.openTrade;

    // A setup that failed on the last bar (and nothing newer is running) is shown as failed today.
    let failedToday: Setup | null = null;
    if (state === "IDLE") {
      const mine = (engine as EngineResult).setups.filter((s) => s.side === side);
      const lastSetup = mine[mine.length - 1];
      if (lastSetup && lastSetup.outcome === "failed" && lastSetup.failDate === last.date) {
        failedToday = lastSetup;
        setup = lastSetup;
      }
    }

    const checklist: ChecklistStep[] = [];
    const step = (s: Step, status: ChecklistStatus, detail: string, numbers: ChecklistStep["numbers"]) =>
      checklist.push({ step: s, title: STEP_TITLES[s], status, detail, numbers });

    let dayOfWindow: number | null = null;
    let windowLength: number | null = null;
    let nextDeadline: string | null = null;
    let stepNo: SideSnapshot["step"] = 0;

    // Shared values for an in-progress / signal / trade setup.
    const s = setup;
    const setupFloor = s ? real(view.sign * s.level - params.sweepDepthAtr * s.atrAtSweep) : null;
    const D = s?.displacementIndex ?? null;
    let triggerV: number | null = null;
    if (D !== null && D < n) {
      triggerV = -Infinity;
      for (let j = D; j < n; j++) triggerV = Math.max(triggerV, view.hi[j]);
    }
    const trigger = triggerV === null ? null : real(triggerV);
    const step1Done = s
      ? `The price went past the pool at ${px(s.level)} on ${shortDate(s.sweepDate)}. The ${w.lowest} price of the sweep is ${px(s.sweepExtreme)}. The ${w.floor} is ${px(setupFloor)}.`
      : "";
    const step2Done =
      s && s.displacementDate
        ? `Displacement on ${shortDate(s.displacementDate)}. The range was ${s.dispRangeAtr?.toFixed(2)} ATR. The close was in the ${w.zone} ${Math.round(100 - (s.closeLocationPct ?? 0))}% of the range. The volume was ${s.dispRvol?.toFixed(2)} times the average.`
        : "";
    const step3Done = s && s.holdDates.length ? `The closes on ${s.holdDates.map(shortDate).join(" and ")} stayed ${w.closeBeyond} ${px(s.level)}.` : "";
    const level1 = { pool: s ? s.level : null, floor: setupFloor };

    if (state === "IDLE") {
      const failNote = failedToday
        ? `The last setup failed on ${shortDate(failedToday.failDate as string)} at step ${failedToday.failedStep}. ${FAIL_TEXT[failedToday.failReason as string].replace("{floor}", w.floor)} `
        : "";
      const st: ChecklistStatus =
        nearestPoolDistanceAtr !== null && nearestPoolDistanceAtr <= params.farAwayAtr ? "now" : "far away";
      step(
        1,
        st,
        failNote +
          (nearestPool
          ? `Wait for a ${w.low} ${w.below} ${px(nearestPool.price)} that stays at or ${w.closeBeyond} the ${w.floor} ${px(floor)}. ` +
              `The pool is ${nearestPoolDistanceAtr?.toFixed(2)} ATR away.`
          : `No pool is ${w.below} the price. Wait for a new swing ${w.low}.`),
        { pool: nearestPool?.price ?? null, floor },
      );
      step(2, "waiting", dispText(nearestPool?.price ?? null), {
        pool: nearestPool?.price ?? null,
        minRange,
        minVolume,
        holdLevel: nearestPool?.price ?? null,
      });
      step(3, "waiting", `Then ${params.holdBars} closes must stay ${w.closeBeyond} ${px(nearestPool?.price)}.`, {
        holdLevel: nearestPool?.price ?? null,
      });
      step(
        4,
        "waiting",
        `Then a close must go ${w.closeBeyond} the ${w.extreme} of the displacement day. The MACD histogram must also ${w.rise}. ${histText}`,
        histNums,
      );
    } else if (s) {
      // SWEPT, HOLDING, MOMENTUM_WATCH, SIGNAL, IN_TRADE
      const sIdx = s.sweepIndex;
      step(1, "done", step1Done, level1);
      if (state === "SWEPT") {
        stepNo = 1;
        dayOfWindow = n - 1 - sIdx;
        windowLength = params.dispWindow;
        nextDeadline = dateAt(sIdx + params.dispWindow);
        step(
          2,
          "now",
          `${dispText(s.level)} The last day is ${shortDate(nextDeadline)}. If the price goes past ${px(setupFloor)}, the setup fails.`,
          { pool: s.level, floor: setupFloor, minRange, minVolume, holdLevel: s.level, deadline: nextDeadline },
        );
        step(3, "waiting", `Then ${params.holdBars} closes must stay ${w.closeBeyond} ${px(s.level)}.`, { holdLevel: s.level });
        step(4, "waiting", `Then a close must go ${w.closeBeyond} the ${w.extreme} of the displacement day. The MACD histogram must also ${w.rise}. ${histText}`, histNums);
      } else {
        step(2, "done", step2Done, { pool: s.level, holdLevel: s.level });
        const Di = D as number;
        if (state === "HOLDING") {
          stepNo = 2;
          dayOfWindow = s.holdDates.length;
          windowLength = params.holdBars;
          nextDeadline = dateAt(Di + params.holdBars);
          const next = dateAt(n);
          step(
            3,
            "now",
            `Close ${s.holdDates.length + 1} of ${params.holdBars} must stay ${w.closeBeyond} ${px(s.level)} on ${shortDate(next)}. ` +
              `If a close is at or ${w.closeBeyond === "above" ? "below" : "above"} ${px(s.level)}, the setup fails.`,
            { holdLevel: s.level, deadline: nextDeadline },
          );
          step(
            4,
            "waiting",
            `Then a close must go ${w.closeBeyond} ${px(trigger)}. The MACD histogram must also ${w.rise}. The last day is ${shortDate(dateAt(Di + params.momWindow))}. ${histText}`,
            { ...histNums, trigger, holdLevel: s.level, deadline: dateAt(Di + params.momWindow) },
          );
        } else {
          step(3, "done", step3Done || "This step needs no closes.", { holdLevel: s.level });
          if (state === "MOMENTUM_WATCH") {
            stepNo = 3;
            dayOfWindow = n - 1 - Di;
            windowLength = params.momWindow;
            nextDeadline = dateAt(Di + params.momWindow);
            step(
              4,
              "now",
              `A close ${w.closeBeyond} ${px(trigger)} gives the signal. The MACD histogram must also ${w.rise}. The last day is ${shortDate(nextDeadline)}. ` +
                `If a close is at or ${w.closeBeyond === "above" ? "below" : "above"} ${px(s.level)}, the setup fails. ${histText}`,
              { ...histNums, trigger, holdLevel: s.level, deadline: nextDeadline },
            );
          } else if (state === "SIGNAL") {
            stepNo = 4;
            nextDeadline = dateAt(n);
            step(4, "done", `Signal on ${shortDate(s.signalDate as string)}. ${w.buy} at the next open on ${shortDate(nextDeadline)}.`, {
              ...histNums,
              holdLevel: s.level,
            });
          } else {
            stepNo = 4;
            const t = openTrade as Trade;
            nextDeadline = dateAt(t.entryIndex + params.timeStopBars);
            step(4, "done", `Signal on ${shortDate(t.signalDate)}. The trade opened on ${shortDate(t.entryDate)} at ${px(t.entry)}.`, {
              ...histNums,
              holdLevel: s.level,
            });
          }
        }
      }
    }

    // Trade plan.
    let plan: SidePlan;
    if (state === "IN_TRADE" && openTrade) {
      const t = openTrade;
      const targetsV = targetCandidates(side, view.sign * t.entry, t.risk);
      plan = {
        kind: "open_trade",
        entry: t.entry,
        entryBasis: `Filled at the open on ${shortDate(t.entryDate)}.`,
        stop: t.stop,
        oneR: t.risk,
        partial: t.partialDone ? null : t.partialLevel,
        targets: targetsV.map(real),
        target: t.target,
        targetType: t.targetType,
        timeStopDate: dateAt(t.entryIndex + params.timeStopBars),
        shares: Math.floor((params.riskPct * account) / t.risk),
        account,
        riskPct: params.riskPct,
        daysLeft: t.daysLeft,
        currentStop: t.currentStop,
        unrealizedR: t.rMultiple,
      };
    } else {
      let entryV: number | null = null;
      let xV: number | null = null;
      let basis = "";
      let atrForStop = atr;
      let entryIdx = n + (params.displacementOnly ? 1 : Math.max(params.holdBars, 1) + 1);
      const sActive = failedToday ? null : s;
      if (state === "SIGNAL" && sActive) {
        entryV = view.cl[n - 1];
        xV = view.sign * sActive.sweepExtreme;
        atrForStop = ind.atrPrev[n - 1];
        entryIdx = n;
        basis = "The close on the signal day. The real entry is the next open.";
      } else if ((state === "HOLDING" || state === "MOMENTUM_WATCH") && sActive && triggerV !== null) {
        entryV = triggerV;
        xV = view.sign * sActive.sweepExtreme;
        basis = `The close on the signal day. It must be ${w.closeBeyond} the ${w.extremest} price since the displacement.`;
        const Di = D as number;
        entryIdx = Math.max(Di + Math.max(params.holdBars, 1), n) + 1;
      } else if (state === "SWEPT" && sActive) {
        entryV = view.sign * sActive.level;
        xV = view.sign * sActive.sweepExtreme;
        basis = `The pool price. The ${w.lowest} price of the sweep so far sets the stop.`;
      } else if (nearestV) {
        entryV = nearestV.v;
        xV = floorV;
        basis = `The pool price. The stop is past the ${w.floor}.`;
      }
      if (entryV === null || xV === null) {
        plan = emptyPlan(account, params, `There is no pool ${w.below} the price, so there is no plan.`);
      } else {
        const stopV = xV - params.stopBufferAtr * atrForStop;
        const R = entryV - stopV;
        const targetsV = R > 0 ? targetCandidates(side, entryV, R) : [];
        const fallback = entryV + params.fallbackTargetR * R;
        plan = {
          kind: "estimate",
          entry: real(entryV),
          entryBasis: basis,
          stop: real(stopV),
          oneR: R,
          partial: real(entryV + params.partialR * R),
          targets: targetsV.map(real),
          target: targetsV.length ? real(targetsV[0]) : real(fallback),
          targetType: targetsV.length ? "pool" : "fallback",
          timeStopDate: dateAt(entryIdx + params.timeStopBars),
          shares: R > 0 ? Math.floor((params.riskPct * account) / R) : null,
          account,
          riskPct: params.riskPct,
          daysLeft: null,
          currentStop: null,
          unrealizedR: null,
        };
      }
    }

    return {
      view,
      pools,
      snap: {
        side,
        state,
        step: stepNo,
        dayOfWindow,
        windowLength,
        nextDeadline,
        nearestPool,
        nearestPoolDistanceAtr,
        floor,
        setup,
        checklist,
        plan,
        openTrade,
        dataError: null,
      },
    };
  }

  /** Opposite-side pools for the next session beyond entryV (this side's view), ≥ minTargetR × R away, nearest first. */
  function targetCandidates(side: Side, entryV: number, R: number): number[] {
    if (dataError) return [];
    const opp: Side = side === "long" ? "short" : "long";
    const minW = entryV + params.minTargetR * R;
    return ctx.pools
      .at(opp, n, nextWeek)
      .map((p) => -p.v)
      .filter((w) => w >= minW)
      .sort((a, b) => a - b);
  }

  const L = sideSnapshot("long");
  const S = sideSnapshot("short");

  // Chart pools within poolChartAtr of the last close.
  const pools: ChartPool[] = [];
  for (const side of [L, S]) {
    let nearest: ViewPool | null = null;
    for (const p of side.pools) if (nearest === null || p.v > nearest.v) nearest = p;
    for (const p of side.pools) {
      const pool = toPool(p, side.view, bars);
      const distanceAtr = Math.abs(last.close - pool.price) / atr;
      if (distanceAtr <= params.poolChartAtr) pools.push({ ...pool, distanceAtr, nearest: p === nearest });
    }
  }

  const markers = engine ? engine.markers.filter((m) => m.index >= chartStart) : [];
  const sma200Series: SeriesPoint[] = chartBars.map((b, i) => {
    const v = ind.sma[chartStart + i];
    return { date: b.date, value: Number.isFinite(v) ? v : null };
  });
  const volThresholdSeries: SeriesPoint[] = chartBars.map((b, i) => {
    const v = ind.avgVol[chartStart + i];
    return { date: b.date, value: Number.isFinite(v) ? params.dispRvol * v : null };
  });

  const sma = ind.sma[n - 1];
  return {
    symbol,
    asOf: last.date,
    nextSessionDate,
    lastClose: last.close,
    atr,
    avgVol,
    macdHist: hist,
    sma200: Number.isFinite(sma) ? sma : null,
    long: L.snap,
    short: S.snap,
    pools,
    chartBars,
    markers,
    sma200Series,
    volThresholdSeries,
    headline: buildHeadline(symbol, L.snap, S.snap, dataError),
    funnel: engine
      ? engine.funnel
      : {
          long: { sweepDays: 0, sweeps: 0, displacements: 0, holds: 0, momentumSignals: 0, entries: 0 },
          short: { sweepDays: 0, sweeps: 0, displacements: 0, holds: 0, momentumSignals: 0, entries: 0 },
        },
    params,
  };
}

function emptyPlan(account: number, params: SweepParams, basis: string): SidePlan {
  return {
    kind: "estimate",
    entry: null,
    entryBasis: basis,
    stop: null,
    oneR: null,
    partial: null,
    targets: [],
    target: null,
    targetType: null,
    timeStopDate: null,
    shares: null,
    account,
    riskPct: params.riskPct,
    daysLeft: null,
    currentStop: null,
    unrealizedR: null,
  };
}

function sideSentence(s: SideSnapshot): string {
  const w = WORDS[s.side];
  const set = s.setup;
  switch (s.state) {
    case "IDLE":
      return s.nearestPool ? `${w.Side}: no sweep yet. Watch ${px(s.nearestPool.price)} ${w.below}.` : `${w.Side}: no sweep yet. No pool ${w.below}.`;
    case "SWEPT":
      return `${w.Side}: step 1. The price went past ${px(set?.level)} on ${shortDate(set?.sweepDate ?? "")}. A displacement must occur by ${shortDate(s.nextDeadline ?? "")}.`;
    case "HOLDING":
      return `${w.Side}: step 2. Closes must stay ${w.closeBeyond} ${px(set?.level)} until ${shortDate(s.nextDeadline ?? "")}.`;
    case "MOMENTUM_WATCH": {
      const trig = s.checklist.find((c) => c.step === 4)?.numbers.trigger;
      return `${w.Side}: step 3. A close ${w.closeBeyond} ${px(trig)} with momentum gives a signal. The last day is ${shortDate(s.nextDeadline ?? "")}.`;
    }
    case "SIGNAL":
      return `${w.Side}: signal today. ${w.buy} at the next open. The stop is near ${px(s.plan.stop)}.`;
    case "IN_TRADE":
      return `${w.Side}: a trade is open. The stop is ${px(s.plan.currentStop)}. The target is ${px(s.plan.target)}. ${s.plan.daysLeft} sessions are left.`;
    default:
      return `${w.Side}: data error.`;
  }
}

export function buildHeadline(symbol: string, long: SideSnapshot, short: SideSnapshot, dataError: string | null = null): string {
  if (dataError) return `${symbol} has a data error: ${dataError} The scan does not check it today.`;
  const plainIdle = (s: SideSnapshot) => s.state === "IDLE";
  if (plainIdle(long) && plainIdle(short)) {
    const watch = [
      long.nearestPool ? `${px(long.nearestPool.price)} below` : null,
      short.nearestPool ? `${px(short.nearestPool.price)} above` : null,
    ].filter(Boolean);
    return `${symbol} is at step 0 on both sides. No sweep yet.${watch.length ? ` Watch ${watch.join(" and ")}.` : ""}`;
  }
  const top = Math.max(long.step, short.step);
  return `${symbol} is at step ${top}. ${sideSentence(long)} ${sideSentence(short)}`;
}
