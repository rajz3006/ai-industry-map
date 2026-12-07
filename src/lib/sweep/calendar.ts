// NYSE trading calendar (2014–2027) for the sweep data layer: weekends, full-day holidays,
// 1:00 PM ET early closes, and the "completed session" rule — a daily bar is final only after
// its session's close plus a buffer (default 30 minutes → 4:30 PM ET on a normal day).
//
// Rules, not a hand-typed list, so a year is not forgotten:
//   holidays  New Year's Day (Sun → Mon; a Saturday Jan 1 is NOT observed on Dec 31), MLK Day,
//             Presidents Day, Good Friday, Memorial Day, Juneteenth (2022+), Independence Day,
//             Labor Day, Thanksgiving, Christmas (Sat → Fri, Sun → Mon), plus one-off closures.
//   early     Jul 3 when it falls Mon–Thu, the day after Thanksgiving, Dec 24 when Mon–Thu.
//
// Relative imports with `.ts` extensions and no `next/*` imports: runs under `node --test`.

/** Minutes after midnight ET. */
export const REGULAR_CLOSE_MIN = 16 * 60;
export const EARLY_CLOSE_MIN = 13 * 60;
export const DEFAULT_BUFFER_MIN = 30;

/** Years whose holidays the rules are known to cover. Outside them only weekends are closed. */
export const CALENDAR_FIRST_YEAR = 2014;
export const CALENDAR_LAST_YEAR = 2027;

/** Unscheduled full-day closures inside the covered years. */
const SPECIAL_CLOSURES: Record<string, string> = {
  "2018-12-05": "National Day of Mourning (George H. W. Bush)",
  "2025-01-09": "National Day of Mourning (Jimmy Carter)",
};

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** Day of week (0 = Sunday) of a calendar date, timezone-free. */
export function dayOfWeek(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** `date` shifted by `days` calendar days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** The n-th (1-based) weekday `dow` of a month; n = -1 means the last one. */
function nthWeekday(y: number, m: number, dow: number, n: number): string {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return ymd(y, m, 1 + ((dow - first + 7) % 7) + (n - 1) * 7);
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lastDow = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return ymd(y, m, lastDay - ((lastDow - dow + 7) % 7));
}

/** Gregorian Easter Sunday (anonymous algorithm). */
function easter(y: number): string {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymd(y, month, day);
}

/** Saturday → Friday before, Sunday → Monday after. */
function observed(date: string): string {
  const dow = dayOfWeek(date);
  if (dow === 6) return addDays(date, -1);
  if (dow === 0) return addDays(date, 1);
  return date;
}

const holidayCache = new Map<number, Map<string, string>>();

/** Full-day NYSE holidays of one year (observed dates) → name. */
export function nyseHolidays(year: number): Map<string, string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const h = new Map<string, string>();
  if (year >= CALENDAR_FIRST_YEAR && year <= CALENDAR_LAST_YEAR) {
    const ny = ymd(year, 1, 1);
    // NYSE rule: a Saturday New Year's Day is not observed on the Friday before.
    if (dayOfWeek(ny) !== 6) h.set(observed(ny), "New Year's Day");
    h.set(nthWeekday(year, 1, 1, 3), "Martin Luther King Jr. Day");
    h.set(nthWeekday(year, 2, 1, 3), "Presidents Day");
    h.set(addDays(easter(year), -2), "Good Friday");
    h.set(nthWeekday(year, 5, 1, -1), "Memorial Day");
    if (year >= 2022) h.set(observed(ymd(year, 6, 19)), "Juneteenth");
    h.set(observed(ymd(year, 7, 4)), "Independence Day");
    h.set(nthWeekday(year, 9, 1, 1), "Labor Day");
    h.set(nthWeekday(year, 11, 4, 4), "Thanksgiving Day");
    h.set(observed(ymd(year, 12, 25)), "Christmas Day");
    for (const [d, name] of Object.entries(SPECIAL_CLOSURES)) if (d.startsWith(`${year}-`)) h.set(d, name);
  }
  holidayCache.set(year, h);
  return h;
}

/** The holiday name if `date` is a full-day NYSE holiday, else null. */
export function holidayName(date: string): string | null {
  return nyseHolidays(Number(date.slice(0, 4))).get(date) ?? null;
}

export function isTradingDay(date: string): boolean {
  const dow = dayOfWeek(date);
  return dow !== 0 && dow !== 6 && holidayName(date) === null;
}

/** True for a 1:00 PM ET early-close session. */
export function isEarlyClose(date: string): boolean {
  if (!isTradingDay(date)) return false;
  const y = Number(date.slice(0, 4));
  if (y < CALENDAR_FIRST_YEAR || y > CALENDAR_LAST_YEAR) return false;
  const dow = dayOfWeek(date);
  const md = date.slice(5);
  if (md === "07-03" && dow >= 1 && dow <= 4) return true;
  if (md === "12-24" && dow >= 1 && dow <= 4) return true;
  return date === addDays(nthWeekday(y, 11, 4, 4), 1);
}

/** Session close in minutes after midnight ET (null on a closed day). */
export function sessionCloseMinutes(date: string): number | null {
  if (!isTradingDay(date)) return null;
  return isEarlyClose(date) ? EARLY_CLOSE_MIN : REGULAR_CLOSE_MIN;
}

export function nextTradingDay(date: string): string {
  let d = addDays(date, 1);
  while (!isTradingDay(d)) d = addDays(d, 1);
  return d;
}

export function previousTradingDay(date: string): string {
  let d = addDays(date, -1);
  while (!isTradingDay(d)) d = addDays(d, -1);
  return d;
}

/** Every trading day from `start` to `end`, both inclusive. */
export function tradingDaysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) if (isTradingDay(d)) out.push(d);
  return out;
}

// --- Eastern-time conversions -------------------------------------------------------------------

const NY_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** US Eastern calendar date and minutes after midnight of an instant. */
export function easternParts(at: Date): { date: string; minutes: number } {
  const p: Record<string, string> = {};
  for (const part of NY_PARTS.formatToParts(at)) p[part.type] = part.value;
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** US Eastern session date of an instant (e.g. an Alpaca daily bar timestamp). */
export function easternDate(at: Date | string): string {
  return easternParts(typeof at === "string" ? new Date(at) : at).date;
}

/** The UTC instant of `minutes` after midnight ET on `date` (DST-aware). */
export function easternToUtc(date: string, minutes: number): Date {
  const [y, m, d] = date.split("-").map(Number);
  for (const offsetH of [5, 4]) {
    const guess = new Date(Date.UTC(y, m - 1, d, 0, minutes + offsetH * 60));
    const p = easternParts(guess);
    if (p.date === date && p.minutes === minutes) return guess;
  }
  return new Date(Date.UTC(y, m - 1, d, 0, minutes + 5 * 60));
}

// --- Completed-session rule ---------------------------------------------------------------------

/** True once `date`'s session has closed and `bufferMin` more minutes have passed at `now`. */
export function isSessionCompleted(date: string, now: Date, bufferMin = DEFAULT_BUFFER_MIN): boolean {
  const close = sessionCloseMinutes(date);
  if (close === null) return false;
  const p = easternParts(now);
  if (date < p.date) return true;
  if (date > p.date) return false;
  return p.minutes >= close + bufferMin;
}

/**
 * The latest session whose daily bar is final at `now`: today after close + buffer
 * (4:30 PM ET by default, 1:30 PM on an early-close day), otherwise the previous trading day.
 */
export function lastCompletedSession(now: Date, bufferMin = DEFAULT_BUFFER_MIN): string {
  const today = easternParts(now).date;
  if (isSessionCompleted(today, now, bufferMin)) return today;
  return previousTradingDay(today);
}

/** The instant the next session after `lastCompletedSession(now)` becomes final. */
export function nextSessionCompletion(now: Date, bufferMin = DEFAULT_BUFFER_MIN): Date {
  const next = nextTradingDay(lastCompletedSession(now, bufferMin));
  return easternToUtc(next, (sessionCloseMinutes(next) ?? REGULAR_CLOSE_MIN) + bufferMin);
}
