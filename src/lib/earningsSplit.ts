// Pure helpers for deciding which earnings dates are "upcoming" and which are "past".
// Client-safe and free of app imports so the server route, the calendar UI and the unit tests all
// share one definition of "today".

const NY_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });

/** YYYY-MM-DD for the given instant on the US Eastern calendar. Earnings are scheduled in US
 * market time, so "today" must be the Eastern date, not UTC's: from ~7-8 pm Eastern the UTC date
 * is already tomorrow, which used to push tonight's reporters into "past". */
export function usEasternDate(d: Date = new Date()): string {
  return NY_DATE.format(d);
}

export interface EarningsRowLike {
  date: string;
  epsActual: number | null;
}

/**
 * Splits date-sorted rows around `todayKey`.
 * - `next` is the first row dated today or later, so a company reporting TODAY shows as
 *   upcoming for the whole day (and stays on the calendar until tomorrow even after it reports).
 * - `previous` is the latest row before today, or today's own row once its actuals are in
 *   (a pre-market reporter), so "last reported" is not a quarter stale on report day.
 */
export function splitEarningsRows<T extends EarningsRowLike>(
  rows: readonly T[],
  todayKey: string
): { previous: T | null; next: T | null } {
  let previous: T | null = null;
  let next: T | null = null;
  for (const r of rows) {
    if (r.date < todayKey || (r.date === todayKey && r.epsActual != null)) previous = r;
    if (next === null && r.date >= todayKey) next = r;
  }
  return { previous, next };
}
